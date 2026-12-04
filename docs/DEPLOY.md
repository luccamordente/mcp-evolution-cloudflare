# Deploy e configuração

O [checkpoint de 16/11/2026](qa/clerk-stabilization-2026-11-16.md) concluiu o vínculo administrativo de Heitor e publicou a correção HTTP do PR #74: versão `0f73662e-bc2d-4700-abf3-49abceba2bc4`, fonte `e66c582f5e846178a30b98bb10d83fcdc60badf1`, em 100%, com probes posteriores aprovados. As verificações pessoais e o encerramento da #66 continuam pendentes; o prazo mínimo transcorrido não autoriza declarar homologação nem retirar o retorno antes dos gates.

O [corte executado em 15/11/2026 UTC](qa/clerk-rollout-preflight-2026-11-15.md#corte-executado-em-produção) publicou Clerk em 100% na versão `1b4fab97-3e69-485c-94c9-5ce4096c0aac`, fonte `47c05b498fc2104854d996b5b85efaef176a1216` (PR #71). O retorno Access seguro `726e4a6c-7314-4878-af52-748097205deb`, fonte `cdd4a73…`, permanece inativo. Builds continuam desabilitados; aplicações/policies Access e secrets de retorno devem ser preservados durante a janela de 24 horas da #66. Os registros anteriores abaixo são históricos; consulte o registro do corte para evidências, limites e pendências.

A retomada de 14/11 autorizou publicação Clerk, abertura de PR e merge no `main`, com aceitação de Heitor adiada explicitamente. Consulte [a decisão e os limites](qa/clerk-identity-linking-2026-11-14.md#autorização-posterior-para-corte-e-integração): preservar a conta ativa sem vínculo, negar navegador até o vínculo verificado e manter as verificações D1 para grants legados. A publicação e as verificações de 15/11 constam no registro do corte acima; os parágrafos datados abaixo descrevem os checkpoints anteriores e não substituem esse read-back.

## Atualização operacional de 14/11/2026

A reconciliação da candidata Clerk preserva a API publicada de seis ferramentas descrita em [TOOLS.md](TOOLS.md). Para a continuidade OAuth, use `search_connections` com `{ "options": {} }`, sem `include`: a resposta fica em `result.structuredContent.data.items` e consulta somente D1. Compare IDs, propriedade, padrão e nome amigável de forma privada; percorra offset/limit caso haja mais de 50 conexões. Teste primeiro o bearer pré-corte, depois o refresh original, preservando issuer/recurso canônico e escopos. Não consulte status live nem mensagens para essa prova.

O retorno Access de 13/11 abaixo é evidência histórica. A publicação confirmada naquele checkpoint operacional de 14/11 às 14:47 UTC foi `8c82f3af3842700b7bacb9e85262dbfe341c59c9`, versão `8e9211a5-c451-4bc5-ab22-192556e1963d`, com `search_contacts`; a versão `6af1ec15…` restaura nomes e envelopes MCP antigos e deixou de ser o retorno preferido. Antes do corte #65, registre novamente o artefato exato e o inventário de configuração, bindings e imagem da versão vigente. O read-back de 14/11 confirmou `observability.redact_query_string=true` ativo; a omissão no fonte dessa publicação não demonstra regressão live. Mantenha `true` explícito na candidata e em qualquer upload de retorno, e confira depois da publicação. Preserve `0011_clerk_identity.sql`, vínculos, KV, dados e revogações; não reative Builds automaticamente.

Para identidade, vínculo, desativação recuperável e corte/retorno Clerk, siga o [procedimento operacional atual](CLERK-OPERATIONS.md). O alvo Clerk development foi aplicado com autorização e conferido em 13/11/2026; isso não configura produção nem comprova migração do login remoto. Os registros datados de publicação abaixo também não comprovam esse corte.

## Fundação de autorização para a migração Clerk

A fundação Access foi publicada com autorização em 13/11/2026: versão final `6af1ec15-cef2-4f01-b4c6-31c0c21e64dc`, artefato `16452515cd819d85557894821225937a9f26b660`. Ela exige usuário D1 `active` no navegador, no consentimento, em cada request MCP e na troca de código/refresh, preservando o login Access. A migration `0011_clerk_identity.sql` é aditiva e não associa usuários automaticamente. Confirme o inventário de IDs, conexão padrão e credenciais cifradas antes e depois, sem registrar os valores secretos. Sua aplicação remota e o vínculo com a instância Clerk correta são etapas autorizadas separadamente.

O retorno deve usar o commit Access já endurecido com essa barreira, preservando as colunas e os vínculos Clerk, o KV OAuth e todas as revogações. Não restaure uma versão com autocadastro ou acesso de contas `disabled`. Uma falha D1 durante emissão/refresh responde `503 temporarily_unavailable`; não a trate como revogação de conta. A desativação explícita impede novo uso e produz `invalid_grant` no token endpoint.

O [plano concreto da #63](qa/clerk-production-2026-11-13.md) usa `versions upload --secrets-file` para preparar código/configuração/secrets juntos, sem tráfego. O domínio Clerk escolhido é `wapilot.com.br`; origem do produto e recurso OAuth permanecem em `app.wapilot.com.br`. A tentativa autorizada de criar production foi recusada pelo plano devido a `app:custom_email_template`; read-back confirmou ausência da instância. O operador então aceitou os e-mails padrão do Clerk em production, dispensando templates personalizados pt-BR e marca WaPilot nesses e-mails, sem autorizar upgrade de plano. A [continuação de 14/11](qa/clerk-production-2026-11-14.md) registra a criação sem clone na mesma aplicação, configuração restrita e templates padrão relidos, além de cinco CNAMEs configurados e domínio/DNS/e-mail/SSL completos às 13:30 UTC. Autoexclusão foi desativada e paths absolutos corrigidos, com read-back pela Frontend API; o formulário público do Account Portal carregou, sem login. A candidata `ed29ef2e-efa4-4a77-8271-5bf4f83ca26f`, fonte `c3e555d`, foi preparada com código/configuração/secrets e relida inativa às 14:12 UTC; esse é o checkpoint histórico da preparação inicial, sem corte. A leitura histórica às 14:12 UTC encontrou a revisão Worker `cce19d4b-683c-4b18-8937-8ec44d13950e`, fonte `a29ea1f…`. O read-back posterior às 14:47 UTC confirmou como retorno Access atual a revisão `8e9211a5-c451-4bc5-ab22-192556e1963d`, fonte `8c82f3af3842700b7bacb9e85262dbfe341c59c9`, com seis ferramentas, publicada em paralelo; o [suplemento da #63](qa/clerk-production-2026-11-14.md#reconciliação-com-a-publicação-paralela-de-seis-ferramentas) registra a candidata reconciliada `353fcb1e-5210-413e-b880-7caf4fe41e02`, fonte `fe2d8ed4…`, inativa por read-back às 14:53:43 UTC, sem corte e sujeita à revisão documental final da #63. Continuidade autenticada e promoção de tráfego pertencem à #65.

## Candidata Clerk: configuração e gates de corte

Esta branch usa a aplicação escolhida `app_3M1uSBQzCMOfMfnraVHBpldbNhx`, sem criar outra aplicação nem substituir o OAuth Provider. A leitura histórica de 13/11 encontrou somente development; production foi criada em 14/11 conforme o registro acima. O alvo de autenticação development foi aplicado e conferido em `v1_ec69bf3a`; autoexclusão foi desligada pelo operador e conferida no Dashboard, e os templates de convite/código foram traduzidos e relidos pela API. O primeiro administrador foi verificado e vinculado somente ao D1 local. Sessão real, renovação, nova aba, saída e consentimento/PKCE/MCP/refresh passaram no perfil privado Tailscale. O formulário de consentimento recebeu correção restrita em `4814bf3`; o painel vazio/cabeçalho móvel em `25fd478`. O segundo convite foi enviado uma vez pelo WaPilot, aceito, verificado e ativado pelo endpoint administrativo, preservando a mesma linha e o inventário. O login do convidado retornou dados `200` sem conexões de terceiros e negou `/admin` com `403`. A [#62 registra evidências e limites de development](CLERK-DEVELOPMENT-ACCEPTANCE.md); configuração, vínculos, corte e validação de produção mantêm seus gates próprios. Não publique a candidata como simples substituição do Access antes desses gates.

Configure na instância correspondente ao D1: Invite-only (`auth_access_control.sign_up_mode=restricted`), código de e-mail para entrada/verificação, `auth_email.immutable=true`, e exclusão da própria conta desativada. Confira essa restrição no provedor, não apenas pela ausência de controles no HTML. O schema do plugin consultado não expõe o bloqueio de exclusão de conta; use a configuração oficial do Dashboard/CLI para conferência autorizada. A UI permanece WaPilot em pt-BR; em production, o operador aceitou e-mails padrão do Clerk sem exigir português ou marca personalizados. Na #63, confira por read-back templates padrão, idioma, aparência, links/variáveis e entrega habilitada. Recebimento real no bootstrap #64 e homologação completa na #65, após o bootstrap, permanecem pendentes; a prova development não os comprova. O rodapé e avisos development do provedor não foram removidos por CSS.

`CLERK_PUBLISHABLE_KEY` é pública; `CLERK_SECRET_KEY` permanece em Workers Secret, e `CLERK_JWT_KEY`, quando usada, é a chave pública PEM da mesma instância. `MCP_PUBLIC_URL` deve ser a origem canônica HTTPS. Configuração ausente/incompatível falha fechada; não há fallback para Access. Preserve KV OAuth, recurso/issuer, segredo de consentimento e chave de cifra. Os secrets Access só são retirados junto ao corte explicitamente autorizado; a lista operacional `ADMIN_EMAILS` é independente.

O build gera `public/auth.js` e preserva a licença da localização. `npm run check` confere os assets gerados, os tipos e os testes; `npx wrangler deploy --dry-run` empacota sem publicar. O protocolo MCP permanece `2026-07-28`, stateless JSON e exclusivamente bearer do Provider. A [janela autorizada de #61 em 13/11/2026](qa/access-return-2026-11-13.md) publicou primeiro `0ffeb7a`/versão `37efb5c0…`, depois a correção de uma linha para `no-store` em `1645251`/versão final **`6af1ec15-cef2-4f01-b4c6-31c0c21e64dc`**, em 100%. O bundle servido confirmou a barreira D1 e o header; duas transições com bearer/refresh anteriores preservaram conexão e escopos. Esse foi o retorno preferido naquela janela, separado da candidata Clerk, preservando as funções nativas que faltavam a `9d598385`; a atualização de 14/11 acima rege o retorno atual.

O read-back final confirmou `observability.redact_query_string=true` e respostas Access autenticadas `no-store` em HTML e JSON. Vars, bindings, Cron, consumers, imagem Container, D1/KV e Secrets existentes foram preservados; `0011` segue pendente, sem aplicação remota. O grant de teste foi revogado, seu bearer retornou 401 e os outros seis grants permaneceram intactos; os tokens locais foram removidos. O consentimento Access legado concede os três escopos exibidos mesmo quando o cliente pede menos; a prova usou apenas leituras e comparou os escopos reais. Isso não é homologação de Clerk production nem execução de #63–66. Os probes foram amostras, sem medição contínua de disponibilidade.

Antes de um futuro corte de Access, homologue login/convite incorporado, idioma, renovação, retorno de aba, saída e os demais gates Clerk no ambiente correto. Preserve a migration aditiva, vínculos e revogações. Para chamadas Wrangler com bindings reais, use `WRANGLER_WRITE_LOGS=false`, capture stdout/stderr somente em memória e devolva apenas resumo sanitizado; o CLI imprime vars na saída padrão. Publicação ou rollback novos exigem seu escopo autorizado.

## Ativação automática de acesso

A ativação automática funciona por padrão e usa o schema atual do D1. Confirme Invite-only na instância Clerk correspondente **antes de publicar**, pois o primeiro login já pode ativar uma conta assim que a revisão entrar em serviço. Configure o endpoint `POST /webhooks/clerk` para `user.created` e `user.updated` e grave a chave de assinatura exclusiva desse endpoint em Workers Secrets como `CLERK_WEBHOOK_SIGNING_SECRET`. Confira uma entrega assinada e o primeiro login com uma identidade autorizada. O [procedimento Clerk](CLERK-OPERATIONS.md#habilitar-a-ativação-automática-de-acesso) descreve a homologação, os sinais operacionais e o retorno à ativação manual.

## Convites e ativação administrativa

Essas operações exigem autorização para usar a instância e enviar o convite real. Confirme que a instância Clerk corresponde ao D1 e que Invite-only, código por e-mail, imutabilidade e bloqueio de exclusão foram conferidos. Não use um ID development no D1 de produção.

1. Entre no WaPilot como Lucca ou Heitor e abra `/admin`; o painel continua somente leitura. Faça a operação própria na mesma origem, enviando a sessão do navegador, `Content-Type: application/json` e `X-WaPilot-CSRF` com o valor do cookie `__Host-wapilot_csrf`. Não copie o cookie de sessão nem a Secret Clerk para scripts públicos, registros ou comandos compartilhados.
2. Envie `POST /admin/invitations` com somente `{ "email": "<endereço aprovado>" }`. `201` significa primeiro envio confirmado. `200` com `pending` reaproveita o convite existente; `awaiting_activation` indica cadastro já criado/aceito. Guarde apenas o `userId` interno retornado. O endpoint não devolve ticket ou link de convite e não ativa a conta.
3. Para reconciliar uma conta que ainda aguarda liberação, obtenha deliberadamente o ID do usuário na instância Clerk correta e confira seu e-mail primário verificado. Envie `POST /admin/invitations/<userId>/activate` com somente `{ "clerkUserId": "user_..." }`. O servidor repete a conferência no Backend API; `200` com `active` confirma o vínculo e a linha D1. Repetir esse mesmo vínculo é seguro. Uma conta desativada sem pendência ou uma reserva de conta privilegiada sem vínculo recebe `409`.
4. Faça read-back no D1 e teste a sessão da pessoa. Confirme os mesmos IDs internos, registros de conexão e padrão; não recrie conexões ou credenciais para concluir o cadastro. Verifique login e consentimento WaPilot em pt-BR e o e-mail recebido antes de declarar o fluxo homologado; em production, os e-mails padrão do Clerk são aceitos, com idioma, aparência e links efetivos registrados. Esse recebimento e a homologação completa são gates #64/#65, posteriores à configuração/read-back da #63.

Em `502`/`503`, mantenha a conta desativada e confira o estado antes de qualquer novo envio. Repetir o **endpoint WaPilot** para a mesma reserva somente faz read-back: ele não repete o POST externo. Enumere todas as páginas de usuários e de convites nos quatro estados, comparando o e-mail exato; uma primeira página de correspondências parciais vazia não comprova ausência. Convite pendente já criado deve ser reaproveitado; usuário já criado segue para ativação. Enquanto essa leitura falhar ou houver operação em voo, não emita outro convite.

Uma reserva sem envio confirmado, ou convite revogado/expirado (`409`), exige reconciliação explícita por operador autorizado. Após confirmar ausência de usuário, de convite válido e de operação ainda em voo, resolva deliberadamente o conflito no Clerk e, se um novo envio foi aprovado, faça **uma única** `client.invitations.createInvitation({ emailAddress: emailCanonico, redirectUrl: origemCanonica + '/accept-invitation', ignoreExisting: false })` no ambiente operacional de confiança da mesma instância. Não registre nem devolva seu objeto de resposta, que contém URL portadora. Confirme o novo estado por leitura antes de repetir qualquer escrita; não use `ignoreExisting: true` como atalho e não apague/recrie a linha D1. A nova chamada ao endpoint WaPilot deve retornar `200 pending`, sem outro e-mail. Essas ações no provedor são separadas da implementação local e não foram executadas na validação simulada.

Para cancelar a pendência ou desativar, marque D1 `disabled` e limpe `invite_pending_at` primeiro. Isso impede que uma ativação esperando o Backend API reabilite a conta. Preserve o vínculo existente e os registros; complete depois a invalidação de assinaturas/entregas, revogação paginada dos grants OAuth e revogação/banimento das sessões conforme o procedimento de desativação. Falhas parciais mantêm a conta desativada e são reconciliadas, sem exclusão de usuário.

## Container do sender

O `wrangler.jsonc` prepara a imagem de `sender/Dockerfile` como `sender`, sob a política nativa `durable_object`, e associa `CallbackSender` ao binding interno `CALLBACK_SENDER`. O controlador escolhe `instance: "lite"` ao iniciar e todas as chamadas usam o objeto de nome fixo `shared`. Essa política não aceita `max_instances` na versão fixada do Wrangler; a escolha de uma única instância é mantida pelo código da aplicação, sem um teto financeiro prometido. O perfil `local` possui seu próprio binding e Container; o perfil `stdio` os exclui.

Não é necessário cadastrar um novo segredo: o controlador deriva um token interno de `TOKEN_ENCRYPTION_KEY` e o passa ao Node como `CALLBACK_SENDER_TOKEN`, sem expor a chave original. Nenhum segredo é colocado na imagem. O processo Node trata SIGTERM e preserva chamadas em andamento durante o encerramento limitado; o controlador define um minuto de inatividade pela API nativa, sem manter um monitor permanente que prolongue a atividade. Não habilite interceptação HTTPS para esse sender, pois DNS, IP e identidade TLS devem permanecer sob o controle do Node.

Validação local: `npm run check`, `npm --prefix sender test`, `npm --prefix sender run test:container`, `npm run test:sender-container` e `npx wrangler deploy --env '' --dry-run`. O dry-run constrói a imagem e o bundle sem publicar. A suíte de Container constrói uma imagem de fixture com CA temporária e usa DNS/TLS controlados; comprova bytes, endereço aprovado, hostname/SNI/certificado e ciclo de vida no Docker/workerd local. O wrapper de rede existe apenas na fixture e não integra a imagem publicada.

O registro de publicação controlada abaixo descreve a infraestrutura remota criada com autorização específica. Antes de declarar conformidade completa em produção, homologue o caminho efetivo do Container na Cloudflare: inicialização e prontidão, uma única instância compartilhada, chamada ativa durante parada, inatividade e nova inicialização, bloqueios de rede, preservação de DNS/IP/TLS e corpo assinado. Ausência de uma instância rodando enquanto o serviço está ocioso é esperada; falha de inicialização não é aceite HTTP do callback e o trabalho deve permanecer sob o controle de D1/Queue.

## Correção dos filtros de monitoramento em 8 de novembro de 2026 (UTC)

Com autorização para publicação, o código `61bf98e` da PR #49 foi publicado na revisão `29d451b8-9251-4b8e-8c4d-7f9f3058c02a`, tag `pr49-61bf98e`. O deployment `688413e5-8685-4173-bf75-13889e69dfd2`, criado às 14:30:57 UTC, foi confirmado com 100% do tráfego. A correção permite selecionar assinaturas por telefone quando o webhook identifica a conversa por JID ou por seu alias individual explícito; grupos mantêm correspondência exata.

Antes da publicação, os 32 fontes do projeto presentes no sourcemap da revisão ativa `c1c273e5-1130-4dac-aff3-d5e1eaa96ed3` foram comparados com a base publicada. A única diferença funcional da candidata era `src/lib/event-deliveries.ts`, preservando GIFs, PDFs e comprovantes. Passaram `npm run check` (39 arquivos, 562 testes) e o dry-run. A publicação foi feita em duas etapas com `wrangler versions upload` e `wrangler versions deploy`, preservando variáveis, segredos e bindings existentes. A aplicação do sender permaneceu na versão 1, com atualização registrada em 02:25:10 UTC; não houve rollout de instâncias do Container nem execução de migrations nesta publicação.

O read-back confirmou `/healthz` e metadata OAuth com `200`, `/mcp` sem bearer com `401` e desafio OAuth, protocolo `2026-07-28` e conexão real online pelo plugin. Na leitura de 14:35 UTC, três notificações novas do monitoramento de grupo, recebidas após a publicação, estavam `accepted`/`http_2xx`, na primeira tentativa e com seus corpos removidos. O aceite HTTP isolado não comprova execução pelo host; posteriormente, o usuário confirmou que o acompanhamento estava funcionando no ChatGPT. Essa confirmação completa a validação do fluxo observado do grupo. Não houve confirmação separada de um monitoramento individual; os testes locais cobrem telefone, JID, aliases e isolamento. O histórico das conversas não foi consultado para essa validação.

## Publicação controlada de MCP Events em 8 de novembro de 2026 (UTC)

Com autorização para publicação e homologação sintética, o commit `4e61c66ed83c61dd64c2219d8d28ad3f8ecd0b9b` foi integrado e enviado ao `main`. A integração preservou comprovantes de envio, GIFs e PDFs da revisão então publicada; o checkout de release `41ec4642ea56a35b1ef3fbaae23e052f08d0c3d9` possui a mesma árvore Git. Passaram `npm run check` (39 arquivos, 553 testes) e o dry-run com construção da imagem. O deploy manual produziu a revisão `f8882fca-2638-4486-a806-2377a1d0957c`, confirmada com 100% do tráfego.

A produção foi mantida na conta existente, após o upgrade informado pelo usuário. Na primeira etapa foram aplicadas apenas as migrations aditivas `0006`–`0008`; o read-back confirmou `0001`–`0008`, mantendo `webhook_events` e `outbound_messages`. A migration destrutiva `0009` ficou fora desse primeiro corte, preservada no Git e fora do diretório de migrations do checkout usado para a aplicação remota. Seu corte posterior está registrado abaixo. Não execute migrations pendentes indiscriminadamente.

As filas `wapilot-events` e `wapilot-events-failed` foram criadas com retenção de 86.400 segundos, com consumidores principal/DLQ, binding `EVENT_DELIVERIES`, Cron `* * * * *`, binding `CALLBACK_SENDER` e aplicação Container `wapilot-callback-sender` sob política `durable_object`. D1, KV OAuth, binding AI, variáveis e os seis segredos existentes foram preservados. Publicações manuais e automáticas concorrentes foram pausadas por confirmação do usuário; a API Workers Builds retornou `403`, portanto a automação não foi verificada por API nem reativada nesta sessão.

A homologação Cloudflare usou uma conexão temporária sem instância real, OAuth normal com consentimento e PKCE, webhook sintético e receptor HTTPS controlado. Passaram desafio assinado, entrega por Queue → Durable Object → Container, verificação dos bytes e assinatura Standard Webhooks, deduplicação, prévia Unicode com 2.000 caracteres, filtro de conversa, renovação e cancelamento. Também passaram bloqueios de IPv4/IPv6 privados, redirect sem seguimento, rejeição de certificado para hostname incompatível e prazo de resposta de aproximadamente dez segundos. A instância compartilhada foi observada parada por inatividade e reiniciou em nova verificação. Ciclos do Cron observados tiveram backlog, retries, falhas e atraso de limpeza iguais a zero. A revogação do grant temporário invalidou seu bearer, revogou as assinaturas e removeu seus segredos, preservando as demais autorizações.

`/healthz` e a metadata OAuth responderam `200`; `/mcp` sem bearer respondeu `401` com o desafio esperado. O plugin WaPilot existente continuou listando conexões após a publicação. No cliente OpenAI, foi confirmada uma assinatura ativa para a conexão e conversa sintéticas, com callback em `connectors.api.openai.com`. Dois eventos distintos (prévia Unicode truncada e código curto exato) foram aceitos na primeira tentativa e tiveram seus corpos removidos. Após o processamento assíncrono, o usuário confirmou o recebimento no cliente e o read-back observou o cancelamento da assinatura pelo host, com remoção do segredo. Isso valida o ciclo sintético Cloudflare → OpenAI, sem atribuir a execução a uma variante específica. A conexão temporária foi então removida; a conexão padrão e as autorizações preexistentes foram preservadas. O grant OAuth, receptor HTTPS e túnel usados no teste controlado também foram encerrados.

Em 8 de novembro, às 13:05–13:09 UTC, as provas adicionais de rede e SIGTERM passaram em um Container temporário na mesma conta Cloudflare. A leitura inicial encontrou a revisão de produção `c1c273e5-1130-4dac-aff3-d5e1eaa96ed3`; o teste reutilizou sua imagem pelo digest `sha256:c50d736dba3e48dfdfc0077f1f7b9fe35cacbe3fb1b953a7ddfe5c8930ff9ac6`, importando os controladores publicados sem alterações. O hash SHA-256 do sender dentro da imagem coincidiu com o fonte local: `5fde5b3feef33122590aa045008d076f306d6440202144d22a5b7e7857fdd270`.

Durante uma chamada HTTPS retida pelo receptor controlado, um diagnóstico fixo via `container.exec` e Inspector restrito ao loopback observou o socket TLS real do processo Node: IP remoto `104.16.231.132:443`, presente nas respostas DNS, SNI igual ao hostname original, certificado autorizado e válido para esse hostname, e TLS 1.3. O receptor verificou os bytes assinados e a ausência de credenciais internas. Em outra chamada ativa, SIGTERM foi enviado ao PID 1; o processo continuou rodando enquanto o receptor retinha a resposta, concluiu o callback com `202`, encerrou o Container e reiniciou sob demanda em aproximadamente 1,4 segundo.

O Worker de diagnóstico exigia segredo próprio e aceitava somente o receptor controlado e comandos fixos. Não recebeu bindings D1/KV/Queues/OAuth nem credenciais de produção. Worker, namespace próprio, aplicação Container, receptor, túnel e arquivos locais temporários foram removidos; a imagem compartilhada de produção foi preservada. Antes e depois da prova, a revisão de produção permaneceu a mesma, `/healthz` respondeu `200` e `/mcp` sem bearer respondeu `401`. O resultado comprova esses casos nessa imagem e execução remotas; não é teste de carga ou garantia de disponibilidade contínua.

Não foram testados `get_message` com mensagem real nem envio remoto com idempotência, e nenhum envio ou mensagem real foi usado nesta homologação.

## Corte da migration 0009 em 8 de novembro de 2026 (UTC)

Após autorização explícita do usuário, `0009_drop_legacy_message_storage.sql` foi aplicada remotamente. Foram removidas apenas as tabelas `webhook_events` (178 registros) e `outbound_messages` (156 registros); nenhum payload legado foi lido ou exportado para realizar o corte. A lista de migrations confirmou `0001`–`0009` aplicadas, sem pendências.

O bundle ativo `c1c273e5-1130-4dac-aff3-d5e1eaa96ed3`, com 100% do tráfego, não continha referências a essas tabelas; o inventário encontrou somente esse Worker vinculado ao D1 de produção. Entre 13:34:04 e 13:37:06 UTC, os eventos de mensagens das duas instâncias que entregam ao WaPilot foram suspensos, mantendo o evento de controle `CONNECTION`. Uma rota para um Worker temporário retornou `503` com `Retry-After` no domínio principal, e o alias workers.dev e as URLs de preview foram temporariamente desativados. A terceira instância cadastrada, com destino de webhook diferente, não foi alterada. Antes do DROP, os registros legados estavam estáveis, as entregas pendentes estavam zeradas e a revisão compatível permanecia ativa.

Contagens e hashes das nove tabelas preservadas ficaram idênticos na conferência imediatamente antes/depois: usuários, conexões (incluindo defaults, ciphertext e hashes de webhook), auditoria, clientes OAuth, idempotência e estado operacional de eventos. `PRAGMA foreign_key_check` não encontrou violações e `PRAGMA quick_check` retornou `ok`. A aplicação manteve o mesmo Provider/KV OAuth e a mesma revisão durante todo o corte.

As configurações originais do provedor, rota, alias e previews foram restauradas; o Worker de manutenção foi removido. Passaram `/healthz` e metadata OAuth (`200`), `/mcp` sem bearer (`401` com metadata), listagem autenticada pelo plugin e um webhook sintético de controle (`202`), sem gerar notificações de mensagem. O ciclo de Cron observado após a retomada teve backlog, retries, falhas de publicação e atraso de limpeza zerados. **Rollback para código que usa as tabelas removidas é incompatível com o schema atual.**

## Leituras históricas de publicação

- Worker: `mcp-evolution-cloudflare`
- URLs: `https://app.wapilot.com.br`, `https://mcp-evolution-cloudflare.luccamordente.workers.dev`
- Revisão conferida em 8 de novembro de 2026: `1717fbe5-779b-4327-8a58-7cae868f679c`, com 100% do tráfego.
- D1: `mcp-evolution` (`d25ad771-5b81-4e41-88ed-6f980a32dbf9`), migrations `0001_init`, `0002_webhook_events`, `0003_connection_defaults` e `0004_remove_connection_runtime_state` aplicadas remotamente. O read-back de 17 de outubro de 2026 confirmou a remoção de `status`/`connection_state` e preservou os dois registros de conexão, seus `instance_id`, flags padrão e timestamps.
- KV OAuth: `3a5b420e14594ee4ae821b720a9bf74a`; preview `29bb2b67785b46bfa7c31d84bbbe9344`.

## Publicação de GIFs em 8 de novembro de 2026

O backend foi publicado no deployment `evolution-go-production`, namespace `evolution`, no cluster `evolution-cluster-production`. A imagem `0.7.4-gif-40d7e022` foi fixada pelo digest `sha256:a6c10733ed858823030025c40a1365f634cea91131db5bf7d10c949f86e54bd6`. O rollout confirmou uma réplica atualizada e pronta. A release preserva a branch de desempenho que já estava em produção, incluindo a versão mais recente da biblioteca de mensagens usada por essa branch.

O Worker foi publicado com a tag `gif-43b4863` e `--keep-vars`, após 396 testes, os testes de aceitação dos dois repositórios e o dry-run. A leitura posterior confirmou a revisão acima com 100% do tráfego. `/healthz` e a metadata OAuth responderam 200; `/mcp` sem bearer respondeu 401 com `resource_metadata`.

As funcionalidades PDF e os comprovantes de envio publicados anteriormente ainda não estavam todos no `main`. A release recuperou os fontes originais do sourcemap da revisão anterior, preservou os cinco módulos PDF e conferiu o hash do WASM publicado. Testes no workerd confirmaram inspeção de páginas e renderização PNG. Antes de outra publicação, confira a versão ativa e as funcionalidades existentes; o `main` sozinho não descreve necessariamente o estado publicado.

Um teste autorizado com GIF confirmou conversão real no container de produção para H.264/yuv420p, sem áudio, com 16 quadros em dois segundos. O envio via MCP foi aceito e a consulta posterior encontrou a mensagem como `video/mp4`, com `gifPlayback=true` e bit 64. Essa verificação não comprova a reprodução visual em todos os dispositivos.

## Deploy automático

O Workers Builds publica o Worker a cada push em `main`. Depois do build, o comando de produção aplica as migrations pendentes ao D1 e só inicia o deploy quando o Wrangler termina com sucesso.

```sh
npx --no-install wrangler d1 migrations apply DB --remote && npx --no-install wrangler deploy --keep-vars
```

As migrations de uma release precisam ser compatíveis com o Worker que serve tráfego durante o build. Se o deploy falhar depois da migration, o schema atualizado continuará em produção. O Wrangler consulta `d1_migrations` na próxima execução para identificar o que ainda falta aplicar.

### Histórico de publicação

Na janela autorizada de #61 em 13/11/2026, Workers Builds foi pausado e a conferência final das 23:36 UTC mostrou **`Disable builds=true`**, branch `main`, root `/`. As leituras paginadas antes das publicações conferiram 80 builds, todos parados, sem execução pendente. Comandos e filtros anteriores foram preservados; consulte o [registro operacional de #61](qa/access-return-2026-11-13.md).

Naquela janela, o Builds permaneceu pausado enquanto o `main` era reconciliado com as funcionalidades publicadas.

A configuração observada anteriormente conectava o Worker ao repositório GitHub `luccamordente/mcp-evolution-cloudflare` pelo Workers Builds. Naquela configuração, pushes em `main` executavam `npm ci` e `npx wrangler deploy`, com `auto_build_enabled` ativo e sem previews.

O push do commit `371901d` gerou o build `1b2e77e1-8469-498d-826e-da7655778a88`, encerrado com sucesso. O endpoint `/healthz` publicado respondeu `200` depois do build.

O `/healthz` publicado respondeu `protocol: 2026-07-28`, e `/mcp` respondeu `401` com `resource_metadata` RFC 9728. O read-back de 17 de outubro de 2026 confirmou que a aplicação Cloudflare Access de `/connections` também cobre `/admin`, reutilizando a audiência configurada para o dashboard, One-time PIN e os dois e-mails autorizados. `/admin` e `/admin/data` também exigem a allowlist operacional explícita de Lucca e Heitor no Worker; mantenha `ADMIN_EMAILS` ausente para usar essa dupla padrão ou configure apenas essa mesma dupla. O `/user/contacts` passa a repassar o parâmetro `search` diretamente ao Evolution Go além da normalização em memória.

O painel `/admin` é somente leitura e não substitui o provisionamento em `/connections?provision=1`. Uma consulta ao painel produz um snapshot único; a atualização é manual e não há polling. Valide `/admin` e `/admin/data` com sessões Access de Lucca e de Heitor, confirme que um usuário autenticado fora da allowlist recebe `403`, e confira que usuários sem conexões ou autorizações continuam presentes. Verifique também que uma falha individual do Evolution Go, do OAuth Provider ou da auditoria aparece como fonte indisponível sem apagar os demais dados; a conexão deve distinguir auditoria indisponível de ausência de atividade. A resposta não contém tokens, claims, payloads ou metadados de auditoria.

As rotas usadas pelo dashboard (`GET /connections/authorizations`, `DELETE /connections/authorizations/:id` e `POST /connections/authorizations/:id/revoke`) devem permanecer na mesma aplicação Access de `/connections`; assim, o `fetch` não redireciona para a aplicação `/api`. Os aliases (`GET /api/authorizations`, `DELETE /api/authorizations/:id` e `POST /api/authorizations/:id/revoke`) permanecem sob a aplicação Access separada de `/api` para clientes compatíveis. Valide a listagem com um usuário autenticado, confirme que grants expirados não são exibidos, que cursores retornam a próxima página e que a revogação de um grant é refletida após o read-back da lista. A política de consentimento aceita múltiplos grants; não declare os demais clientes desconectados ao revogar apenas um.

Para entrar na interface, abra `https://app.wapilot.com.br/connections` ou `https://app.wapilot.com.br/admin`, escolha a autenticação Cloudflare Access, informe `luccamordente@gmail.com` ou `heitorsalazar@gmail.com` e digite o One-time PIN enviado por e-mail. A sessão do navegador é independente do OAuth usado por clientes MCP; não use o token MCP no navegador.

## Segredos

Foram configurados `TOKEN_ENCRYPTION_KEY`, `CONSENT_SECRET`, `ACCESS_JWKS_URL`, `ACCESS_ISSUER`, `ACCESS_AUDIENCE` e `EVOLUTION_GLOBAL_API_KEY` como Workers Secrets. `EVOLUTION_BASE_URL` está configurado como `https://zipt-zopt.neurau.com.br`. Uma chamada controlada sem token de instância respondeu `401 not authorized`, confirmando que o endpoint está acessível sem declarar uma conexão autenticada como sucesso.

Revalide os segredos e bindings no ambiente antes de publicar. A transição de mensagens exige a ordem abaixo; aplicar todas as migrations enquanto o Worker antigo ainda grava nas tabelas legadas quebra o ingresso e os envios antigos. Publicação, segredos e migrations remotas precisam de autorização específica.

Cadastre cada instância em `/connections` ou `POST /api/connections` com nome amigável, ID da instância, número opcional e token específico. A resposta de criação entrega uma única URL de webhook. Para acompanhar mensagens recebidas e envios próprios, habilite os eventos live `Message` e `SendMessage` no formato JSON:API aceito pela instância. Histórico e eventos de protocolo ficam fora da seleção.

## Verificação

```sh
curl -i https://app.wapilot.com.br/healthz
curl -i https://app.wapilot.com.br/mcp
curl -i https://app.wapilot.com.br/.well-known/oauth-protected-resource/mcp
```

O teste com um cliente real MCP e qualquer envio WhatsApp dependem da autenticação do cliente e de uma conexão Evolution Go real. Não execute envio real sem destinatário e conteúdo definidos.

## Feedback ao WaPilot

`submit_feedback` usa o binding D1 e o agendamento já configurados e dispensa segredos adicionais. A migration aditiva `0017_product_feedback.sql` cria a tabela `product_feedback`.

1. Rode `npm run check` e `npx wrangler deploy --dry-run` antes da publicação.
2. Em uma publicação autorizada, confira o banco de destino e a lista de migrations pendentes. Aplique e confirme `0017_product_feedback.sql` antes de publicar o Worker que anuncia `submit_feedback`.
3. Atualize o catálogo do cliente MCP e confira a ferramenta em `tools/list`. Verifique a oferta para um recurso ausente, a recusa do usuário e o encaminhamento de uma falha temporária para a recuperação da ferramenta. Com autorização para gravar no ambiente de destino, use uma conta de teste ativa e feedback sintético aprovado. Confira a referência devolvida e a linha no D1. Repita com a mesma chave e os mesmos dados para confirmar a referência original.

Para revisar feedback, use a interface privada do D1 com acesso operacional autorizado. Filtre pela referência do envio ou por data, usando os campos `id`, `category`, `created_at` e `expires_at`. Leia `message` na sessão privada quando precisar avaliar o relato. Os registros expiram após 90 dias e são removidos na próxima execução bem-sucedida da limpeza agendada. Consulte o [contrato da ferramenta](TOOLS.md#feedback-ao-wapilot).

## Configuração da leitura de PDFs

`get_message` com `options.include: ["document-text"]` em PDF usa o binding `AI` já declarado no `wrangler.jsonc`, pelo método `toMarkdown`, sem nova chave ou serviço de OCR. Configure `DOCUMENT_STORAGE_ORIGINS` com origens HTTPS exatas aprovadas para PDFs; essa allowlist é independente das de áudio e imagem e exclui a origem de `EVOLUTION_BASE_URL`. Sem configuração válida, o download falha fechado. A alteração de configuração só entra em produção após publicação autorizada.

Atualize o catálogo do cliente após publicar e permita pelo menos **90.000 ms** por chamada. O WaPilot espera até 60.000 ms, aceita até 8 MiB ou `MAX_MEDIA_BYTES` menor e devolve até 200.000 caracteres, sem truncamento. O binding não garante cancelamento remoto de conversão em andamento; evite repetir automaticamente uma chamada interrompida. PDF e texto não são persistidos pelo WaPilot.

A entrega não inclui OCR. Valide separadamente PDFs textuais, digitalizados e mistos, conferindo que a limitação seja comunicada e que texto parcial não seja apresentado como cobertura completa. Testes automatizados usam conversão simulada e não comprovam extração, qualidade ou latência reais. Consulte o [contrato da ferramenta](TOOLS.md#leitura-unificada), a [API de conversão](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/usage/binding/) e o [processamento de PDFs](https://developers.cloudflare.com/workers-ai/features/markdown-conversion/how-it-works/#pdfs). O stdio anuncia a mesma ferramenta unificada, mas não fornece o binding de IA nem habilita bindings remotos.

## Configuração da transcrição de áudio

O `wrangler.jsonc` declara o binding `ai: { binding: "AI" }` para transcrição de áudio via `get_message` com `options.include: ["transcript"]` no MCP HTTP. A inferência usa o modelo `@cf/openai/whisper-large-v3-turbo` diretamente pelo binding, sem token REST adicional ou AI Gateway. Cada chamada gera consumo de Workers AI; não há cache nem retry de inferência. O binding só passa a existir no Worker publicado após um deploy autorizado; o perfil stdio não o utiliza nem habilita bindings remotos.

Configure `AUDIO_STORAGE_ORIGINS` com as origens HTTPS exatas aprovadas para o download de áudios, separadas por vírgula. Use somente origens sem curingas, caminhos, queries ou credenciais; a origem de `EVOLUTION_BASE_URL` é excluída mesmo se cadastrada. Esta allowlist é independente de `IMAGE_STORAGE_ORIGINS` e não concede permissão de download de imagens. A ferramenta exige mensagem e áudio retidos, aplica até 8 MiB (ou `MAX_MEDIA_BYTES`, se menor) e falha explicitamente quando o arquivo não está disponível.

Após uma publicação autorizada, atualize o catálogo do cliente e configure seu timeout para pelo menos **360.000 ms**. O WaPilot usa 300.000 ms para a operação completa; o cliente ou o serviço de inferência podem encerrar a chamada antes. Valide com uma amostra autorizada de nota de voz Ogg/Opus e de anexo de áudio, incluindo idioma original, formato de saída e ausência de áudio/URLs/credenciais na resposta e na auditoria. Os testes mockados não comprovam codec, qualidade ou latência reais. Não confunda `deploy --dry-run` com publicação ou validação de uma inferência remota.

Em 30 de outubro de 2026, a primeira revisão de transcrição, `dc18ea3d-f4ce-41cc-b1e8-42f6b3f09fee`, foi publicada após `npm run check` (291 testes) e dry-run. O read-back confirmou o binding `AI`, `AUDIO_STORAGE_ORIGINS` e os segredos existentes. `/healthz` e a metadata OAuth responderam `200`; `/mcp` sem bearer respondeu `401` com o desafio OAuth. Uma chamada autenticada de `connection_status` pelo plugin WaPilot também funcionou. Essa validação inicial ainda não incluía transcrição de áudio real. A revisão anterior era `42f49c15-f664-4e1c-9982-bb5840786219`.

Na mesma data, o diagnóstico reproduziu `audio_unavailable`/502 em dois áudios: o runtime Workers rejeitava `redirect: 'error'` antes de acessar o storage. A revisão ativa acima trocou a opção por `manual` nos downloads de áudio e imagem, preservando a rejeição de respostas 3xx. Antes do deploy autorizado, passaram `npm run check` (293 testes) e dry-run; o teste de regressão no workerd falhou com o código anterior e passou após a correção. O read-back confirmou 100% do tráfego na nova versão. As verificações públicas mantiveram os resultados esperados e as duas mensagens de áudio informadas pelo usuário foram transcritas com sucesso pelo plugin WaPilot em produção. Essa observação comprova essas amostras naquela sessão; outros formatos e a qualidade da transcrição não foram avaliados em produção.

Consulte o [contrato da ferramenta](TOOLS.md#leitura-unificada) e as fontes oficiais de [binding Workers AI](https://developers.cloudflare.com/workers-ai/configuration/bindings/), [Whisper Large v3 Turbo](https://developers.cloudflare.com/workers-ai/models/whisper-large-v3-turbo/), [uso de dados](https://developers.cloudflare.com/workers-ai/platform/data-usage/) e [limites de duração do Worker](https://developers.cloudflare.com/workers/platform/limits/#duration).

## Build do comprovante e leitura de imagens

`npm run build:receipt` gera `src/generated/send-receipt.ts` a partir da UI do comprovante. O hook do Wrangler executa o mesmo comando; `npm run check` confere o artefato com `check:receipt`. O recurso é estático, sem dados de usuários ou credenciais, e não invoca ferramentas. Não há recurso ou build de galeria.

Para ler imagens com `get_message`, configure `IMAGE_STORAGE_ORIGINS` com origens HTTPS exatas aprovadas pelo operador. Não inclua curingas, caminhos, queries, tokens ou credenciais. A origem de `EVOLUTION_BASE_URL` é sempre excluída; o download rejeita redirects e não encaminha credenciais ao storage. A retenção e a disponibilidade da mídia pertencem ao provedor. Consulte [o contrato de leitura](TOOLS.md#leitura-unificada).

## Assinaturas MCP Events

As migrations `0007_event_subscriptions.sql` e `0008_event_deliveries.sql` criam assinaturas, marcadores de revogação, deduplicação e outbox de entregas. Reutilizam D1, OAuth KV, `TOKEN_ENCRYPTION_KEY` e `CALLBACK_SENDER`, sem novo segredo. Não aplicam migrations remotas nem publicam recursos. O código interrompe todas as gravações e leituras do arquivo geral/cache de envios. A migration `0009_drop_legacy_message_storage.sql` elimina as duas tabelas legadas sem copiar payloads; ela está preparada e testada localmente, sem aplicação remota nesta entrega.

`test/mcp-events.test.ts` executa o Provider 1.2.3 real com KV e D1 locais no workerd, credenciais sintéticas criadas por APIs públicas e sender HTTP controlado. Confere discovery do SDK 2.3.1 sem atualização de dependências, autorização, desafio/assinatura, prazos, concorrência, rotação, cancelamento e revogação. O `2xx` da verificação comprova somente o desafio. O handler agendado já integra a limpeza e cada entrega revalida autorização; a publicação futura deve homologar o ciclo completo no cliente OpenAI com autorização específica; não confundir os testes locais com essa homologação.


### Filas e retenção de MCP Events

O HTTP configura `EVENT_DELIVERIES` como produtor de `wapilot-events`, consumidor nativo nessa mesma fila e DLQ `wapilot-events-failed`. A DLQ tem consumidor de drenagem, `max_retries: 0` e nenhuma outra DLQ. As duas filas contêm somente IDs; corpo, assinatura e callback ficam fora do broker. O Cron `* * * * *` limpa entregas/origens, assinaturas e operações de envio, depois recupera trabalhos pendentes. O perfil `local` usa filas com sufixo `-local`, D1/KV sintéticos explicitamente locais e produtor com `remote: false`. O perfil `stdio` declara filas e Cron vazios, sem Container, KV ou bindings remotos.

Antes de qualquer publicação autorizada, criar ou atualizar **tanto a fila principal quanto a DLQ** com retenção de no máximo **86.400 segundos**. O schema instalado do Wrangler 4.150 não expõe retenção no `wrangler.jsonc`; a CLI oferece a opção `--message-retention-period-secs`. Exemplos somente para futura execução autorizada, não executados nesta implementação:

```sh
npx wrangler queues create wapilot-events --message-retention-period-secs 86400
npx wrangler queues create wapilot-events-failed --message-retention-period-secs 86400
# Para filas já existentes, usar queues update <nome> com a mesma opção.
```

Criar a DLQ explicitamente antes do deploy evita depender de criação automática com retenção padrão. Conferir as duas configurações no controle remoto após eventual criação; o dry-run não comprova existência nem retenção. [Comandos oficiais de Queues](https://developers.cloudflare.com/queues/reference/wrangler-commands/) e [configuração de DLQ](https://developers.cloudflare.com/queues/configuration/dead-letter-queues/) descrevem essas operações. Esta etapa não executou `queues create/update`, deploy, migração remota ou mensagens reais.

O D1 limita cada entrega a seis tentativas e mantém os intervalos de 1, 2, 4, 8 e 15 minutos e a hora original, inclusive após queda, restart, publicação repetida ou DLQ. São transitórios `408`, `429`, `5xx`, rede, inicialização e timeout; `410`, `413`, redirects, outros status permanentes e destinos/contratos bloqueados encerram o trabalho. O Cron recupera até 100 IDs devidos por minuto, priorizando publicação ausente/mais antiga. Uma publicação sem consumo pode ser repetida após um minuto; o consumidor usa posse condicional de 60 segundos para conter duplicatas. A DLQ apenas reconhece o ID e libera publicação pendente, sem envio direto ou reset de orçamento. Não reenvie jobs manualmente alterando estado, contadores ou prazos no D1. Corrija a dependência indisponível e deixe Cron/consumidor usar o estado existente; entregas terminais ou vencidas exigem novos eventos live, sem replay.

Monitore os logs JSON `mcp_events_maintenance`: `backlog`, `retries` (reattempts nos registros retidos), `failures`, `publication_recoveries`, `publication_failures`, `lease_recoveries`, `attempt_limit_failures`, `cleanup_lag_ms` e `schedule_lag_ms`. Backlog crescente com falhas de publicação aponta a fila; leases recuperados repetidamente apontam interrupções/armazenamento; retries/falhas com fila saudável apontam autorização, sender ou callback. Atrasos de limpeza/agendamento acima da cadência de um minuto pedem investigação do Cron e D1. `mcp_events_ingress` conta descartes inválidos, não suportados e excessivos; `mcp_events_delivery`, `mcp_events_queue` e `mcp_events_dlq` contam transições, falhas de infraestrutura e drenagem. Os logs não contêm valores de mensagens, IDs, callbacks completos, segredos ou assinaturas. Esses sinais não consultam mensagens periodicamente.

`test/event-recovery.test.ts` complementa `test/event-deliveries.test.ts` pelas entradas reais HTTP/Queue/agendamento no workerd, com D1 e Provider/KV locais reais. Cobre perda de publicação, backoff, restart, falha ao guardar aceite, concorrência/posse antiga, autorização, prazos exatos, DLQ e métricas sanitizadas. Um aceite externo seguido de falha local pode duplicar a notificação; `2xx` não comprova execução do agente. O transporte interno usa prazo absoluto validado também no Node, sem depender de propagação de cancelamento; testes Container cobrem prontidão lenta e DNS/TLS tardios. Essas provas locais não comprovam broker remoto, retenção das filas, egress da Cloudflare ou execução no cliente OpenAI.


## Procedimento da transição de mensagens

Publicação e exclusão de dados de produção exigem autorização específica. O DROP foi autorizado separadamente e executado no corte registrado acima. Os registros de publicação são históricos; antes de uma nova etapa remota, confirme Worker, revisão com tráfego, automação de builds, migrations aplicadas, filas e retenção, segredos, bindings e versão do provedor. Suspenda publicações automáticas concorrentes durante a mudança autorizada.

A ordem segura separa a expansão do schema da remoção:

1. Prepare um checkout de release do commit revisado. Para a primeira aplicação de migrations, mantenha nesse checkout somente `0001`–`0008` em `migrations/`; deixe `0009` fora do diretório temporariamente, preservada no Git. Confira a lista pendente com `npx wrangler d1 migrations list mcp-evolution --remote`. Aplique o prefixo com `npx wrangler d1 migrations apply mcp-evolution --remote` somente após conferir essa lista. As tabelas antigas continuam disponíveis para a revisão anterior; não reescreva migrations já aplicadas.
2. Crie ou confira ambas as filas com a retenção descrita acima e publique o bundle revisado com `npx wrangler deploy --env ''`. Esse código funciona com as tabelas legadas ainda presentes, sem acessá-las. Confirme 100% do tráfego na revisão nova, ausência de produtores antigos e saúde de MCP/UI/webhook, filas, Cron e sender. Não use divisão de tráfego com revisões antigas durante o DROP.
3. Abra uma janela de manutenção para o corte destrutivo: pause ingresso de webhook no provedor e novas operações MCP, aguarde chamadas antigas em andamento terminarem e confirme que nenhum outro Worker ou consumidor usa as tabelas legadas. Se não puder confirmar a ausência de escritores antigos, adie o DROP. Recoloque `0009` no diretório do mesmo checkout, confira que é a única migration pendente e aplique-a. Não copie seus payloads para outra tabela, exportação ou cache. Confira por consultas sem conteúdo a ausência de `webhook_events`/`outbound_messages`, integridade de FKs e preservação de usuários, conexões, defaults, ciphertext, hashes de webhook, auditoria e registros operacionais válidos; OAuth continua no mesmo Provider/KV.
4. Retome o ingresso e as operações, valide os endpoints de saúde e OAuth e execute o ciclo de homologação autorizado abaixo. Compare a configuração preservada por IDs e resultados seguros, sem expor tokens ou conteúdo. Observe backlog, falhas e atraso de limpeza por pelo menos um ciclo do Cron.

Depois do DROP, rollback para código que consulta ou grava as tabelas antigas é incompatível. Prefira correção para frente ou uma revisão já compatível com o schema final. Restaurar código não restaura D1; não recrie histórico nem restaure payloads para contornar a remoção. Antes do DROP ainda é possível voltar ao código anterior, mas ele retomaria a retenção legada; mantenha a manutenção até decidir o próximo passo autorizado. Não publique os perfis de desenvolvimento `local`/`stdio`.

Protocolo completo de homologação, respeitando a autorização de cada etapa e os resultados já registrados: com receptor controlado, comprove no Container real da Cloudflare resolução DNS, IP conectado, SNI/hostname/certificado, rejeição de redes privadas/redirects, bytes assinados, prazo absoluto e parada/retomada. Depois, no cliente OpenAI autenticado, verifique discovery, desafio, assinatura, evento sintético via webhook, callback e execução observada do agente. Testes de `get_message` com mensagem real e de uma ação com a mesma chave de idempotência exigem autorização para os dados e efeitos reais; defina destinatário e conteúdo finais antes de enviar. Confirme cancelamento via `events/unsubscribe`, revogação e limpeza. Logs e resultados devem permanecer redigidos. Um `2xx`, teste local ou dry-run não comprova execução do agente, e a instância compartilhada não é teto de custo.

As assinaturas nativas de MCP Events duram até sete dias. O corpo de uma entrega pendente fica disponível por até uma hora desde o recebimento e é removido após aceite ou encerramento. IDs e resultados ficam disponíveis por 24 horas. Os metadados de assinaturas inativas ficam disponíveis por até 24 horas após o fim, e o marcador de revogação permanece por sete dias. Idempotência de envio guarda somente metadados por 24 horas. Consulte [ARCHITECTURE.md](ARCHITECTURE.md) para o detalhe e [TOOLS.md](TOOLS.md#assinaturas-mcp-events) para cancelamento, conteúdo não confiável e limites. Histórico integral depende exclusivamente da retenção do provedor, sem promessa de disponibilidade, replay ou entrega exatamente uma vez; aceite seguido de falha de armazenamento pode duplicar notificações.

## Compatibilidade Composio (9 de novembro de 2026)

O adaptador HTTP atende envelopes Streamable HTTP 2025 sem headers/metadados exclusivos de 2026, com JSON e servidor por request. O caminho 2026 mantém validação estrita. Sem SSE, sessões, novas migrations ou mudanças de OAuth. Testes de compatibilidade cobrem initialize, catálogo, leitura, escopos e logs sanitizados. Depois da publicação, repetir sync na Composio; este patch não muda o catálogo e não exige recriar o toolkit.

A release parte do `main` remoto `5dba442`; os 32 fontes de aplicação no sourcemap da produção `17e00fc4-2ddc-4139-97df-8f29a2565b9c` coincidem com essa base. As alterações locais de envios/histórico desta conversa e a branch local de updates cifrados ficam fora deste patch.

O dry-run de upload passou reutilizando a imagem `sender` já publicada, fixada pelo digest verificado no metadata da versão ativa. A configuração temporária de release substitui somente a origem Dockerfile pela referência da mesma imagem e não é versionada. A publicação usou `wrangler deploy --env '' --containers-rollout none --keep-vars`, modo nativo que reutiliza a metadata do Container ativo sem construir imagem nem exigir uma mudança na aplicação Container. O upload padrão sem essa opção exigia `containers:write`; o endpoint de conteúdo isolado também foi recusado durante a validação de exports, antes de qualquer alteração. Nenhuma migration foi executada.

Validação da candidata: galeria e typecheck passaram; os 40 arquivos de teste passaram, totalizando 568 testes, com `TMPDIR=/home/orca/.cache/wapilot-test-tmp`. Esse diretório permite executar as fixtures de hooks/CLI, ao contrário do `/tmp` montado com `noexec`. O dry-run passou e o WASM PDF é idêntico ao publicado. Somente `src/lib/oauth.ts` muda entre os 32 fontes existentes de produção e a candidata; `src/lib/mcp-http.ts` é o único módulo de aplicação novo.

A publicação autorizada do código `d52c4dd` ativou a revisão `101a1fc3-50ee-4c32-b020-2f7f3a8bfda0` em 9 de novembro, às 19:21:26 UTC, com 100% do tráfego. O read-back confirmou bindings (incluindo variáveis e nomes de Secrets), data/flags de compatibilidade, placement, observabilidade, assets, exports e metadata/imagem do Container idênticos aos da revisão anterior. `/healthz` e metadata OAuth responderam 200; `/mcp` sem bearer manteve 401 com metadata. O cliente MCP moderno autenticado continuou listando conexões.

O Wrangler terminou com status não zero porque tentou reaplicar os dois consumidores de Queue e recebeu `10000 Authentication error`: faltam permissões de atualização de consumidores nesta sessão. O upload e a ativação do Worker já haviam concluído; não confundir esse erro com falha de publicação do código. A configuração de consumidores não foi alterada por essas requisições recusadas. Não foram recriadas filas nem executados envios WhatsApp para validar este patch.

Estado Git: a release parte do último `origin/main` conferido (`5dba442`) e preserva seus fontes de produção. Nem toda branch histórica está incorporada por ancestralidade; algumas já têm patches equivalentes. A branch local `fix/secret-encrypted-update` contém dois commits não incorporados e não foi publicada nesta entrega. As alterações mais amplas de envio/histórico no checkout original desta conversa também permanecem fora da release.

O read-back dos dois consumidores confirmou os IDs existentes, a fila principal com batch 10/espera 1 segundo/3 retries/DLQ original, e a DLQ com batch 10/espera 1 segundo/0 retries. O Cron permaneceu `* * * * *`, com timestamp de modificação original. Os probes públicos com curl confirmaram 200/200/401, incluindo `resource_metadata` no desafio sem bearer; a chamada autenticada do plugin passou. Requests Python sem user-agent adequado receberam 403 na borda e não foram tratados como prova de falha do Worker.

## Integração final da sessão de 9 de novembro de 2026

A integração reúne a compatibilidade Composio já publicada, os dois commits locais de diagnósticos de mensagens criptografadas (`6e1380d` e `86e7461`), os resultados explícitos e consulta de envios, a preservação de IDs confirmados, os motivos de conteúdo indisponível e os logs sanitizados. As regras foram reconciliadas: motivos específicos de falha criptografada prevalecem sobre `not_retained_or_unknown`; atualizações não suportadas permanecem metadados explícitos. A consulta de envio não descriptografa credenciais de instância nem inicia requests ao provedor.

A base de produção conferida era `d64caf25-d5ed-4bb0-9c9d-8d4845dd2808`, publicada automaticamente após o push de compatibilidade, com os 33 fontes idênticos a `main` em `b67a3b4`. O bundle final deve preservar essa base mais as mudanças integradas. Não há nova migration, mudança de segredo, imagem Container ou configuração de Queue. Publicação usa `--containers-rollout none --keep-vars`; a tentativa de reaplicar consumidores pode ser recusada pelas permissões da sessão, portanto confirme o estado real do Worker e faça read-back dos consumidores.

Naquela publicação, a orientação foi sincronizar o catálogo Composio para obter a antiga ferramenta `get_send_status`; a consulta atual é `get_message` com `options.idempotencyKey`. Esse patch mantém leitura/histórico dependentes da retenção do provedor e não comprova suporte de MCP Events na Composio. Não afirma recuperação de conteúdo criptografado antigo já descartado nem correção retroativa dos incidentes de atraso de entrega.

Validação integrada: galeria e typecheck passaram; 40 arquivos, 592 testes passando, incluindo os testes da branch cifrada, compatibilidade legada/moderna, envio concorrente/timeout, falhas de gravação/auditoria, isolamento do lookup, motivos específicos de conteúdo e metadados de atualização sem suporte. O dry-run nativo também passou. Os arquivos alterados foram comparados às credenciais reais da sessão sem encontrá-las no conteúdo candidato; `.env.stdio` permanece ignorado e fora da release.

### Resultado da integração final

O merge `3d783b45b469c9ac760dc279ec2664c6a0fab203` foi enviado ao `main`, incluindo como segundo pai a branch remota de updates cifrados (`b9ff711`). Os dois commits anteriormente só locais foram publicados com as mesmas árvores de arquivos, novos identificadores remotos e trailers `Original-commit`; os objetos locais originais também foram preservados em tags de arquivo. As branches desta sessão e de updates cifrados estão incorporadas ao `main`; o checkout original foi reconciliado com a integração e ficou limpo, preservando um backup local das alterações anteriores. Arquivos de credenciais ignorados não foram incorporados.

O deploy manual ativou `d3e46208-1636-476d-af8a-16e522ab3f2c` às 20:25:27 UTC, mantendo a imagem Container então ativa. Em seguida, o deploy automático do GitHub ativou `c691265b-b2f8-485a-a540-c7023476f71f` às 20:26:06 UTC, com 100% do tráfego. A reconstrução automática mudou o digest da imagem do sender de `db4eab…` para `d30871…`; não houve mudança nos fontes do sender nesta integração. Não declarar a imagem inalterada após o build automático.

O read-back da revisão automática conferiu os 34 fontes de aplicação idênticos ao `main`, incluindo `src/lib/message-update.ts` e `get_send_status`. Bindings, variáveis/Secrets, exports, assets, compatibilidade e observabilidade ficaram iguais à base. Os dois consumidores mantiveram IDs e configurações originais (principal: batch 10, espera 1s, 3 retries; DLQ: batch 10, espera 1s, 0 retries). O comando manual voltou a terminar com o aviso de permissões na reaplicação dos consumidores; o código já estava ativo e a leitura confirmou que os consumidores não foram alterados. Nenhuma migration foi aplicada.

Verificação pública: health e metadata OAuth 200; MCP sem bearer 401. A listagem autenticada de conexões passou. A validação de motivos cifrados e consulta de envios usa os testes locais de comportamento; não foram gerados novos envios WhatsApp, callbacks ou envelopes cifrados reais para este rollout. Composio precisa de sync manual para anunciar a nova ferramenta de consulta; suporte a assinaturas de eventos permanece uma validação separada.


### Renderização visual de PDF

A renderização usa `@hyzyla/pdfium` 3.0.0 e seu WASM incluído no bundle, mais `fast-png` 8.0.0 para PNG. Não requer novo binding, serviço, storage ou credencial. A importação WASM é estática para o Workers; não deve ser trocada por download/compilação dinâmica. Use a allowlist `DOCUMENT_STORAGE_ORIGINS` já existente. O dry-run inicial desta integração mediu aproximadamente 3.0 MiB gzip de Worker com WASM; confirme limites do plano e tamanho final antes de publicar. O dry-run não comprova aceitação de tamanho no plano atual nem latência/memória sob documentos adversariais. Nenhuma publicação é necessária para a prova local workerd.
### PDF original no MCP HTTP

`get_message` com `options.encodingFormat: "application/pdf"` usa os mesmos `DOCUMENT_STORAGE_ORIGINS`, limite de mídia e credenciais já usados pela leitura textual. Não exige novo binding ou infraestrutura. Clientes precisam aceitar recursos MCP binários incorporados de até 11.184.812 bytes em Base64 mais envelope, e aguardar pelo menos 90 segundos. A presença da ferramenta no catálogo não garante acesso ao arquivo pelo agente: valide a transferência e leitura temporária no host desejado antes de declarar compatibilidade. O teste local documentado em `DEVELOPMENT.md` não valida uma revisão publicada. Nenhum deploy foi necessário para a prova local.

### Inspeção de PDFs

`get_message` com `options.include: ["metadata"]` compartilha a dependência WASM e a configuração de documentos da leitura de páginas; não cria bindings, persistência ou inferência. Valide o bundle completo com dry-run: o adapter precisa manter os exports nativos PDFium de texto, rótulos e bookmarks. O trabalho por chamada é limitado a 5 páginas/trechos de 4.000 caracteres e 100 bookmarks com travessia máxima de 2.000. Cliente: espere 90 segundos e preserve os cursores e identificadores retornados. O prazo de 60 segundos coopera entre etapas, sem prometer interromper uma operação WASM síncrona em andamento.


### Publicação da leitura progressiva de PDF — #27

Deploy autorizado em 2026-11-07 às 03:01 UTC (6 de novembro no horário local), a partir de `integration/issue-27-pdf`, código `9711218`. Revisão publicada: `f41463aa-c534-465d-98b8-4b6e96af7865`, confirmada com 100% do tráfego; anterior: `12b93c0e-97b9-4093-bfdc-58096d8d782c`. O comando usou Wrangler local 4.150.0, perfil `wapilot`, conta proprietária do Worker `e972fc5484db86f0468fa2cf78f61870` e ambiente principal explícito `--env ''`. Nenhum push ou migration foi necessário.

O read-back confirmou bindings e variáveis idênticos à revisão anterior, incluindo `AI` e `DOCUMENT_STORAGE_ORIGINS`; segredos foram preservados. O bundle publicado mediu 8.294,17 KiB bruto / 3.076,36 KiB gzip e startup de 98 ms. O dry-run passou; o código havia passado nos 415 testes antes desta publicação, sem mudanças posteriores no código.

Verificações remotas: `/healthz` respondeu 200 com MCP `2026-07-28`; `POST /mcp` sem bearer respondeu 401 com desafio OAuth e `resource_metadata`; a metadata do recurso respondeu 200. Uma chamada autenticada de `connection_status` pelo conector WaPilot funcionou. Essas verificações não executaram leitura de PDFs privados nem inferência. Naquela revisão, o catálogo anunciava `get_message_document`, `inspect_message_document` e `read_message_document_pages`. Na API atual essas capacidades ficam em `get_message`; mantenha pelo menos 90 segundos de timeout. A validação dos PDFs no host de produção continua aberta conforme [PDF-VALIDATION.md](PDF-VALIDATION.md).

## Publicação da ferramenta unificada de envio

Esta mudança prepara `send_message`, os schemas por `message.kind`, o adaptador de envio e a migration `0010_unified_send_fence.sql`. Não publica Worker, aplica migration remota, altera infraestrutura ou envia mensagens reais. Os registros anteriores deste documento são históricos e não comprovam o estado atual do deployment.

A troca de catálogo remove `send_text`, `reply_to_message`, `send_media` e `forward_message`. Os nomes antigos não são anunciados nem aceitos como ferramentas. As reservas antigas continuam protegidas até sua expiração original; a consulta operacional atual usa `get_message` com `options.idempotencyKey` para registros de `send_message`. Clientes precisam atualizar as chamadas para o novo envelope, sem transformar uma ação de resultado desconhecido em uma nova chave.

Antes de um corte autorizado, execute esta sequência:

1. Confirme o commit e a versão do backend em uso, o Worker com tráfego, a automação de builds e as migrations já aplicadas. Compare os formatos pretendidos com a [matriz de suporte](SEND-MESSAGE.md#inventário-do-provedor-e-suporte-futuro).
2. Execute `npm run check`, `npm run test:acceptance:send` e `npx wrangler deploy --dry-run`. A aceitação conectada usa somente instância e dados sintéticos locais, com a fronteira WhatsApp substituída. O dry-run não comprova o schema remoto ou o comportamento em dispositivos.
3. Confira a lista remota de migrations pendentes. Aplique `0010_unified_send_fence.sql` antes de publicar o novo Worker ou migrar clientes. Os triggers impedem, em ambos os sentidos, a reserva de uma chave ativa entre as operações antigas e `send_message`, sem copiar conteúdo ou reiniciar validade. A migration não remove registros.
4. Publique o bundle revisado somente com autorização de publicação. Preserve OAuth, Access, D1, KV, filas, Cron e imagem do sender conforme o read-back atual. Não publique os perfis `local` ou `stdio`.
5. Atualize os catálogos WaPilot e Composio e confirme que só `send_message` é anunciada como ferramenta de envio. Confira as variantes, os escopos e a consulta por chave de idempotência. A presença de um nome antigo em cache não autoriza repetir uma escrita por outro nome.
6. Confira `/healthz`, `/.well-known/oauth-protected-resource/mcp` e o `401` com metadata OAuth em `/mcp` sem bearer. Com cliente autenticado, confira isolamento da conexão e a consulta de um registro sintético autorizado. Homologue envio/renderização em Android, iOS e WhatsApp Web separadamente, somente com destinatário, conteúdo e autorização definidos.

`SEND_MEDIA_ORIGINS` é uma variável opcional com origens HTTPS exatas, separadas por vírgula. Ela autoriza os downloads do provedor usados por figurinha, URLs de prévia em `link.text`, cabeçalhos de botões e mídia de carrossel. Vazia, ela bloqueia essas fontes remotas; anexos Base64 não exigem essa variável. Não inclua a origem da API, curingas, credenciais ou caminhos. Não copie URLs privadas de arquivos para a configuração ou documentação.

O perfil de produção em `wrangler.jsonc` aprova explicitamente `https://storage.neurau.com.br` em `SEND_MEDIA_ORIGINS`, permitindo reutilizar essa mídia nos cartões do carrossel. As allowlists de leitura não concedem permissão de envio. Essa configuração só passa a valer em produção após uma publicação autorizada; um merge no Git, isoladamente, não confirma sua ativação.

A allowlist no Worker não impõe resolução DNS, limites de egress ou política de redirects ao processo Go. Aprove somente origens confiáveis, incluindo seus redirects e assets de metadados, e confirme a política no backend antes de ampliar esse acesso. URLs de botões são destinos apresentados ao destinatário e não entram nessa allowlist de downloads.

As lacunas de evento nativo, templates, Pix, áudio sem PTT, notas de vídeo, coordenadas zero e opções ignoradas do carrossel estão na matriz. Não declare esses formatos disponíveis a partir de um teste de outra variante. Erros depois do despacho continuam com resultado desconhecido e sem retry automático; aceite não comprova entrega, leitura ou renderização.

### Resultado da publicação em 11 de novembro de 2026

A publicação autorizada do commit `698f6a4` ativou a revisão `d26781ee-b263-4fa8-a7d8-7c212830d42d`, com 100% do tráfego às 15:37:52 UTC. O read-back confirmou a migration `0010` e os dois triggers de bloqueio entre os namespaces de envio. Bindings, variáveis, Secrets, configuração de compatibilidade e metadata da imagem Container foram preservados. O comando usou `--env '' --keep-vars --containers-rollout none`.

O Wrangler terminou com erro ao tentar reaplicar os consumidores existentes de Queue, porque a credencial da sessão não tem essa permissão. O upload e a ativação do Worker já haviam concluído. Nenhuma segunda publicação foi iniciada para contornar esse erro. A comparação de versões confirma os bindings preservados, mas não substitui uma leitura atual da configuração dos consumidores.

Os probes públicos retornaram 200 em `/healthz` e na metadata OAuth, e 401 com `resource_metadata` em `/mcp` sem bearer. O catálogo autenticado retornou 15 ferramentas e 18 variantes de `send_message`, sem as quatro ferramentas antigas de envio.

Os catálogos em cache dos clientes WaPilot e Composio ainda anunciam nomes antigos. A sessão não dispõe de controle de atualização do catálogo WaPilot nem da chave de projeto exigida pelo endpoint de sync da Composio. O sync desses clientes permanece pendente. Os envios de homologação usaram o novo catálogo diretamente pelo proxy MCP autenticado da conexão existente, sem recriar a autorização.

Seis amostras autorizadas foram enviadas uma vez cada, com chaves de idempotência distintas, nas variantes texto, lista, enquete, botões, imagem e documento PDF. Todas receberam aceite e apareceram no histórico retido de origem e destino. O histórico de origem registra a mesma mensagem citada nas seis amostras. No destino, texto, imagem e PDF preservam o ID citado, enquanto os registros interativos não expõem esse campo. A renderização dos formatos e das citações em dispositivos não foi verificada. Esses resultados não comprovam eventos nativos, leitura, nem compatibilidade universal dos clientes WhatsApp.

## Reescrita do catálogo em cinco ferramentas — preparação de release

A candidata incorpora os fontes já publicados na versão `6af1ec15-cef2-4f01-b4c6-31c0c21e64dc`, recuperados do sourcemap autenticado e comparados ao checkout: autorização de usuários ativos no D1, respostas autenticadas sem cache, conteúdo nativo e envio de eventos. Essas mudanças preservam a produção; não migram o navegador para Clerk. Os testes de autorização reutilizam as fixtures da implementação anterior, com bootstrap explícito apenas no desenvolvimento local.

O dry-run de release usa uma configuração temporária ignorada, com a imagem Container por digest recuperada da revisão ativa. Isso evita reconstruir a imagem e permite validar o bundle sem Docker. A publicação deve usar `versions upload` e `versions deploy`, preservar as variáveis remotas e não reaplicar consumidores de Queue ou migrations. A consulta remota de migrations não encontrou pendências antes do corte. O acesso a Workers Builds retornou 403; a existência de deploy automático não foi confirmada.

### Resultado do corte em 14 de novembro de 2026

O commit `a29ea1f20c443c497be65dca221eb43f1ef97db3` foi publicado no `main` pelo conector GitHub, com árvore idêntica à candidata local. A revisão `cce19d4b-683c-4b18-8937-8ec44d13950e` foi ativada no deployment `b749d9e2-adbf-418a-aa92-1afbe4afd543` e confirmada com 100% do tráfego às 12:53 UTC. Como o Wrangler exige o escopo adicional de Containers mesmo para a imagem existente, o upload foi feito pela API de versões com bindings herdados e a configuração exata de runtime da revisão anterior. Antes da ativação, o read-back confirmou igualdade completa de runtime e bindings, incluindo a imagem por digest. Nenhum Container, consumidor de Queue, segredo ou migration foi alterado.

Passaram `npm run check` (735 testes, 13 condicionais ignorados), o dry-run com imagem existente e 283 verificações focadas após o ajuste de uma asserção que podia coincidir com os dígitos de um UUID aleatório da auditoria. O stdio também passou nos oito testes de reinício, isolamento e retenção.

A produção respondeu 200 em `/healthz` e na metadata OAuth, e 401 com desafio `resource_metadata` em `/mcp` sem bearer, sem header de sessão. O proxy OAuth autenticado da conexão Composio existente confirmou exatamente `search_connections`, `search_groups`, `search_messages`, `get_message` e `send_message`. Leituras com protocolos 2025-11-25 e 2026-07-28 funcionaram. A consulta de conexões incluiu uma conexão online; buscas de grupos e mensagens com filtro sintético exclusivo retornaram vazio. Paginação inválida retornou `invalid_options`, ID sintético ausente retornou `message_not_found` e envio deliberadamente incompatível foi rejeitado com `invalid_options` antes de despacho. Nenhuma mensagem real foi enviada nem mídia privada processada. Catálogos dos clientes ainda podem exigir atualização/reconexão.

### Restauração da busca de contatos — 14 de novembro de 2026

O commit `8c82f3af3842700b7bacb9e85262dbfe341c59c9` restaura `search_contacts(query, options?)`, elevando o catálogo HTTP/stdio para seis ferramentas. A busca reutiliza o cliente autorizado existente, com busca por nome/telefone, deduplicação por ID/JID e paginação local após o filtro. Conexão e paginação ficam em `options`, seguindo o contrato reescrito.

A revisão `8e9211a5-c451-4bc5-ab22-192556e1963d` foi ativada no deployment `7b8288a0-5738-4424-9861-b98c5a7ce324`, confirmada com 100% do tráfego. O read-back confirmou runtime e bindings idênticos aos anteriores; nenhuma migration, segredo, imagem de Container ou consumidor de Queue foi alterado. Passaram `npm run check` (742 testes, 13 condicionais ignorados), 33 testes focados com os casos adicionais de consulta inválida e dry-run reutilizando a imagem publicada. Uma chamada OAuth autenticada pelo plugin WaPilot executou `search_contacts` com filtro sintético exclusivo e retornou `items: []`, `hasMore: false` e a conexão resolvida. Os probes públicos preservaram 200 em saúde/metadata e 401 com desafio OAuth no MCP sem bearer. Nenhuma mensagem foi enviada.

### Limpeza após revisão da reescrita

A revisão desde `084d530` identificou a galeria ainda presente no código/build, instruções de assinaturas apontando para uma ferramenta removida e a perda de `SEND_MEDIA_ORIGINS` no stdio. A limpeza remove UI, assets, adaptadores de teste e ramos de build antigos, mantendo as seis ferramentas atuais, os registros históricos e a proteção de reservas de envio antigas. O build vigente é `build:receipt`/`check:receipt`. A validação de URL de imagem agora pertence diretamente ao leitor retido; mensagens e citações compartilham a projeção que remove URLs privadas.

O stdio novamente passa a allowlist de envio configurada ao servidor. Sua fixture percorre um envio sintético de figurinha por uma origem aprovada, além das leituras e reinícios já existentes; não há download de mídia pública real ou envio WhatsApp nessa prova. A orientação de recuperação de assinaturas usa `search_messages` com os campos de conexão, conversa e limite dentro de `options`.

A limpeza revisada foi publicada no commit `33eefb3d38c7a4675849903e9545dba2361cd4d2`, versão `94ee520f-a4af-4a0c-8be7-8bf7f5cc3f6c`, deployment `47d5b0a0-a86e-4605-a0b3-09a7727c6704`, confirmado com 100% do tráfego. Passaram `npm run check` (736 testes, 13 condicionais ignorados) e dry-run com a imagem existente. Runtime e bindings foram comparados à versão ativa anterior e ficaram idênticos; nenhuma migration ou imagem foi alterada. O catálogo permanece com seis ferramentas. Uma consulta OAuth autenticada de contatos com filtro sintético retornou vazio; saúde e metadata retornaram 200 e MCP sem bearer retornou 401 com desafio OAuth. Nenhuma mensagem real foi enviada.

## Links temporários de anexos

O download de anexos não exige binding, migration ou segredo novo. Reutiliza `TOKEN_ENCRYPTION_KEY`, o cadastro D1 e as allowlists existentes de leitura. Imagens usam `IMAGE_STORAGE_ORIGINS`, áudio usa `AUDIO_STORAGE_ORIGINS` e os demais tipos usam `DOCUMENT_STORAGE_ORIGINS`. Configure origens HTTPS exatas somente quando aprovadas pelo operador. `MCP_PUBLIC_URL` precisa apontar para o domínio HTTPS público que serve o Worker.

A rota `GET /attachments/:token` deve chegar ao Worker sem login Access: o token autenticado e cifrado é a autorização temporária exclusiva para aquele anexo. Isso não altera a proteção Access da UI nem OAuth de `/mcp`. Os links duram 15 minutos, não são invalidados imediatamente pela revogação de um grant OAuth e devem ser tratados como credenciais temporárias. Evite registrar URLs completas dessa rota em ferramentas de observabilidade externas.

Verifique em homologação com um anexo sintético: obtenha o link via `get_message` ou `search_messages` com `include: ["attachments"]`; confira bytes, MIME, nome e `Cache-Control: no-store`; um token adulterado ou expirado deve retornar 401. O retorno por MIME original é um recurso binário MCP incorporado e depende das capacidades do cliente. Os testes locais usam D1, HTTP e storage simulados; não comprovam disponibilidade de mídia em produção.

## Códigos de erro e bloqueio de ações

Antes de publicar o Worker com os códigos expressivos, aplique `0012_send_action_conflict.sql` usando o fluxo autorizado de migrations D1. Ela substitui os dois triggers de reserva por versões que sinalizam `send_action_conflict`, mantendo os bloqueios de deduplicação em ambas as direções e os registros existentes. Não reescreva `0010`, que já pode estar aplicada. Os testes locais aplicam toda a sequência de migrations e conferem os conflitos com a nova sinalização. A migration remota e a publicação não são executadas pela checagem local.


### Logs de links temporários de anexos

O contrato `/attachments/:token` contém uma capacidade de 15 minutos no path. Preserve `observability.enabled=true`, `redact_query_string=true` e logs sanitizados da aplicação (`logs.enabled=true`), com `logs.invocation_logs=false` e `traces.enabled=false`: logs automáticos de invocação podem registrar a URL completa, e a redação de query não protege o path. Confira esses campos no read-back da nova versão completa antes da promoção. A configuração no fonte não comprova alteração live.

## Release same-row message observations

This release adds observation and delivery fields inside existing message metadata. It adds no relational column, table, index, queue, or history cache. Existing unrelated migrations keep their own release requirements.

1. Record the reviewed WaPilot and Go commit IDs, immutable build artifacts, active prior versions, runtime bindings, and sender image. Run `npm run check`, the [connected acceptance launcher](../DEVELOPMENT.md#verify-same-row-observations-through-mcp-and-postgresql), and the Go PostgreSQL and CLI regressions documented in its `docs/message-observation-acceptance.md`.
2. Run `npx wrangler deploy --dry-run --containers-rollout none`. This validates the Worker bundle only. Preserve `wrangler.jsonc`, existing Containers, and sender images. Without Docker, a complete Container build remains unverified.
3. Under deployment authorization, publish WaPilot first. Confirm legacy-provider reads, normal messages, missing IDs, and connection isolation through the authenticated MCP. Check runtime bindings by read-back. Then publish the reviewed Go producer under its separate deployment authorization.
4. Verify authorized synthetic receipt-only, pending, and original rows through MCP and Go reads. Confirm default search exclusion, explicit receipt inspection, successful pending JSON, processing 409, and promotion without delivery regression. A successful inspection does not guarantee later recovery.
5. Confirm structured history diagnostics in the already enabled logging pipeline. Count outcomes and skip reasons without message IDs as metric labels. Keep source and destination authorization, classification, restoration, reviewed private plans, backups, and CAS as separate operational gates in the Go repair runbook. No test run authorizes production repairs.
6. Retain compatible rollback artifacts. Keep metadata intact and check receipt filtering and pending reads after rollback. Old consumers or writers that ignore markers can expose receipts as messages or regress stored state. Use a verified compatible version or pause affected ingestion and reads until compatibility is restored. Data rollback requires separate approval and the repair tool's conditional checks.

No deployment, production repair, real WhatsApp send, or key negotiation is performed by these checks. The historical loss cause and Cloud Logging delivery after deployment remain operational verification items.

## Migration de encerramento de assinaturas pelo painel

Aplique `0014_event_subscription_stops.sql` antes de publicar a revisão que inclui o painel de assinaturas. A migration cria o marcador de encerramento e os índices usados pelas listas. Ela é aditiva e usa o D1 existente.

Depois de usar o encerramento pelo painel, faça rollback somente para uma versão que consulte o marcador no cadastro e na renovação. Uma versão anterior pode reativar uma assinatura encerrada pelo titular.

## Publicação de destinos de webhook

Aplique somente a migration aditiva `0015_webhook_destinations.sql` antes de publicar o Worker que consulta o novo esquema. Publique a imagem atualizada do sender junto com essa revisão. A imagem aceita as chamadas assinadas existentes e a nova variante bearer.

O fallback fica desativado enquanto `WEBHOOK_ROUTINE_HOST` estiver ausente. Confirme o host e a rota pela URL de uma rotina sintética autorizada. Configure `WEBHOOK_NATIVE_CLIENT_IDS` como array JSON de IDs OAuth verificados de clientes com MCP Events. A chave da rotina é um argumento da ferramenta MCP. Aplique os valores ao Worker e aguarde a reinicialização do Container para que o processo receba o host. Confira o caso A6 do [plano de implementação](plans/WEBHOOK-SUBSCRIPTIONS.md#acceptance-tests) antes de divulgar a disponibilidade. Para voltar ao sender anterior, desative o fallback e encerre as entregas bearer pendentes primeiro.

## Publicação de atualização de mensagens

Publique primeiro a revisão do provedor que registra `POST /message/actions`. Confirme a migration de histórico e a versão do contrato em um ambiente de teste. Execute a [aceitação conectada](../DEVELOPMENT.md#aceitação-de-atualização-de-mensagens) com as duas revisões da release.

Em contas pareadas de teste, confira recibos em um grupo com dois autores, privacidade de leitura, mensagem de voz reproduzida e mudanças de etiqueta em um dispositivo vinculado. Compare os resultados com a [matriz de ações](plans/UPDATE-MESSAGE.md#action-inventory-acceptance-gate) antes de publicar o Worker. Depois de publicar, confirme a ferramenta no catálogo MCP e a exigência de `mcp:write`.

## Entrega de webhooks gerenciados

Aplique `0016_managed_webhook_credentials.sql` antes de colocar a nova revisão do Worker em tráfego. Prepare e confira o digest do sender que aceita callbacks gerenciados com credenciais independentes. O [plano de corte](plans/MANAGED-WEBHOOK-STANDARD-WEBHOOKS.md#cutover-and-rollback) lista as verificações do inventário, da versão do provedor e do canário.

Durante o canário, configure `WEBHOOK_MANAGED_CANARY_GRANT_ID` para o grant autorizado a usar o novo contrato. Renove a assinatura de teste com a URL, conversa e credencial esperadas pelo destino. Os demais cadastros legados conservam seu modo. Depois de verificados os casos do grupo e a execução na rotina real, remova a restrição do canário e converta os demais destinos por renovação. Atualize a descrição publicada do serviço e recarregue o catálogo no cliente para conferir os argumentos opcionais.

O campo operacional `retry_safe` começa desativado. Habilite-o para um destino somente após comprovar que o receptor deduplica antes de executar efeitos. Valide com uma repetição do mesmo `eventId` no modo de credenciais escolhido para o destino. Após encerramento, uma nova ativação volta ao padrão conservador.

### Filtros com várias conversas

Aplique `0018_managed_webhook_filters.sql` no D1 antes de publicar. A migration converte o filtro armazenado das assinaturas criadas pela ferramenta para `conversationIds`. Ela preserva IDs, autorizações, chaves, estado e prazos. Os registros de MCP Events nativo preservam o formato de entrada da própria API.

Após a troca de versão, confira se todas as assinaturas com destino gerenciado têm `conversationIds` no filtro salvo. Se a versão anterior criou ou renovou registros durante o corte, reaplique o SQL idempotente da migration. Atualize o catálogo do cliente e confira um caso aceito e um caso filtrado no receptor controlado. Antes de voltar a uma versão que lê somente a conversa singular, encerre as assinaturas que usam mais de uma conversa ou filtros de conteúdo. Consulte os [testes de aceitação](plans/MANAGED-WEBHOOK-FILTERS.md#acceptance-tests).

## Migration de `message.activity`

1. Em D1 local, exercite a atualização a partir de `0018_managed_webhook_filters.sql` com assinaturas nativas legadas, destinos gerenciados e entregas já selecionadas. Confira a preservação de IDs, autorizações, vigências, referências e entregas. Rode `npm run check` e o dry-run do Worker.
2. Antes do merge, confira as migrations pendentes e registre o ponto de restauração do D1. O Workers Builds aplica `0019_message_activity.sql` antes de publicar o Worker que anuncia o novo evento. A migration amplia o conjunto de nomes aceitos no armazenamento e mantém o formato dos registros legados.
3. Em cliente MCP Events autenticado, confirme que o catálogo anuncia somente `message.activity`. Selecione mais de uma conversa e filtre uma mensagem sintética por direção e conteúdo. Confirme a entrega assinada com `name: "message.activity"` e compare o tipo, a direção e o ID no receptor controlado. O aplicativo deve fornecer seu callback sem solicitar URL de rotina ao usuário. Confira renovação, cancelamento e as operações compatíveis para uma assinatura nativa legada vigente.
4. Em caso de rollback, mantenha a migration aplicada. A revisão anterior do Worker ignora as assinaturas de `message.activity` no ingresso porque `conversation_id` fica vazio. Notificações desse evento já selecionadas seguem a política normal de entrega.

### Corte do contrato de webhook e alinhamento nativo da #85

1. Antes da publicação, ajuste rotinas que decidem por `name` para aceitar `message.activity` e escolher a direção por `type` ou `data.direction`. Durante a transição, aceite também os nomes anteriores em reentregas, que preservam os bytes já preparados.
2. Preserve as assinaturas e credenciais existentes. Após o corte, novas notificações usam o novo nome. Em receptor controlado, confira ambas as direções em uma assinatura preexistente e depois renove com o mesmo filtro. A omissão de `filter.events` e a seleção das duas direções reencontram o mesmo ID.
3. Atualize a descoberta do aplicativo. Confira `connectionId` no novo cadastro nativo, a renovação de uma assinatura implícita vigente com os argumentos originais e a vigência sem expiração com `refreshBefore: null`. Compare texto e metadados com o webhook e confira que corpos serializados acima de 256 KiB registram falha sem chamar o destino. Encerre a assinatura de teste.

A #85 reutiliza o schema da migration `0019_message_activity.sql`. Execute migrations remotas e publicação somente na etapa de release autorizada.

Destinos do canário que ainda usam o modo anterior ao webhook gerenciado mantêm a prévia e a autenticação bearer. Novas notificações trazem `name: "message.activity"`, `type` e `data.direction`. Assinaturas que omitem `events` ou listam as duas direções continuam recebendo somente entradas até a conversão. Confira a seleção efetiva na resposta da ferramenta e valide a mesma assinatura após convertê-la.

Ao restaurar uma versão anterior à #85, verifique a cobertura das assinaturas com uma única direção. O leitor anterior ignora os registros com `filter.events`. Essas assinaturas voltam a selecionar mensagens quando o Worker compatível retorna ao tráfego. Registros que acompanham ambas as direções mantêm o filtro compatível com a revisão anterior.

Use a revisão compatível para renovar webhooks com palavras-chave cuja normalização de caixa ultrapassa 100 pontos de código. Revisões anteriores calculam outro ID para novos registros desse caso e uma renovação pode criar uma segunda assinatura.
