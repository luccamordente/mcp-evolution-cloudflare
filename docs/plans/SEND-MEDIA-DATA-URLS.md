# Aceitar Base64 nos campos de mídia do WaPilot

O cliente envia uma URL de dados `data:<mime>;base64,<bytes>` nos campos de mídia do `send_message`. O próprio valor informa o MIME. Remova `options.mediaSource` e `options.mimeType` do schema público e use as rotas de envio atuais.

| Tipo de envio | Campo que recebe a URL de dados |
| --- | --- |
| Imagem, vídeo, documento, GIF, nota de voz e mídia no Status | `message.url` |
| Figurinha | `message.url` |
| Cabeçalho de botões | `message.header.url` |
| Cabeçalho de carrossel | `message.cards[].header.imageUrl` ou `message.cards[].header.videoUrl` |

Use `message.url` com `message.kind: "image"` para enviar uma imagem como `data:image/png;base64,<bytes>`. Para uma nota de voz WAV, use `message.kind: "voice_note"` e `data:audio/wav;base64,<bytes>`. Para publicar uma imagem ou vídeo no Status, use `options.to: "status"`.

## 1. Validar a mídia no envio

- [ ] Em `src/lib/send-message.ts`, exija uma URL de dados para mídia direta e Status. Para figurinhas e cabeçalhos, aceite URLs de dados e HTTPS nos campos atuais. Aplique a lista de origens aprovada ao caminho HTTPS e limite a mudança aos campos de mídia da tabela.
- [ ] Extraia o MIME e os bytes no preparo do envio. Reuse a validação de Base64 e de MIME por variante. Aplique `MAX_MEDIA_BYTES` à soma dos anexos em linha e respeite o limite do envelope MCP. Rejeite Base64 inválido, MIME incompatível com a variante, conteúdo vazio e excesso de tamanho antes do despacho.
- [ ] Use hashes dos bytes e MIME no fingerprint de idempotência. Preserve o fingerprint da mídia direta quando os bytes e os demais argumentos normalizados forem os mesmos. Mantenha bytes e URLs de dados fora dos logs, da auditoria e dos erros.
- [ ] Em `src/lib/evolution.ts`, encaminhe Base64 simples pela rota `/send/media` e bytes multipart pela rota `/send/status/media`. Ambas já têm um caminho para bytes. [Handler de mídia](https://github.com/neurau/evolution-go/blob/d868344fabf74b584ef69008a73329456b4bfead/pkg/sendMessage/handler/send_handler.go#L333-L369) · [Handler de Status](https://github.com/neurau/evolution-go/blob/d868344fabf74b584ef69008a73329456b4bfead/pkg/sendMessage/handler/send_handler.go#L865-L923)
- [ ] No backend, decodifique URLs de dados nos campos de mídia de `/send/sticker`, `/send/button` e `/send/carousel` antes do caminho de download. Reuse os conversores e construtores de mensagens. Valide os bytes e devolva erro antes do despacho se um anexo solicitado falhar. A revisão consultada só tem o caminho de download nessas rotas. [Figurinha](https://github.com/neurau/evolution-go/blob/d868344fabf74b584ef69008a73329456b4bfead/pkg/sendMessage/service/send_service.go#L1649-L1702) · [Botões](https://github.com/neurau/evolution-go/blob/d868344fabf74b584ef69008a73329456b4bfead/pkg/sendMessage/service/interactive_builder.go#L118-L155) · [Carrossel](https://github.com/neurau/evolution-go/blob/d868344fabf74b584ef69008a73329456b4bfead/pkg/sendMessage/service/send_service.go#L2735-L2790)

A prova desta etapa é uma chamada MCP que produz a mensagem nativa com o anexo pedido, usando a fixture Go.

## 2. Orientar os clientes MCP

- [ ] Em `MCP_COMMON_INSTRUCTIONS` de `src/lib/mcp.ts`, instrua o agente a ler os bytes reais do arquivo com os recursos do cliente e codificá-los em Base64. Se o cliente não consegue ler o arquivo, instrua o agente a pedir uma cópia acessível. Use `voice_note` para áudio convertido em nota de voz e `document` com `application/octet-stream` e o nome original para enviar o arquivo como documento.
- [ ] Em `TOOL_DESCRIPTIONS.send_message` e nos campos do schema em `src/lib/send-message.ts`, mostre a sintaxe `data:<mime>;base64,<bytes>` e indique onde cada variante recebe a mídia. Assim, clientes que consultam apenas `tools/list` recebem a mesma orientação.
- [ ] Em `src/lib/tool-recovery.ts` e no mapeamento de erros em `src/lib/mcp-options.ts`, indique o caminho público do campo e oriente o cliente a corrigir a URL de dados ou o MIME. Atualize `docs/SEND-MESSAGE.md`, `docs/TOOLS.md` e `docs/ARCHITECTURE.md` com o contrato e exemplos de imagem e nota de voz.

A prova desta etapa é encontrar a orientação de envio em `server/discover`, em `tools/list` e na recuperação para uma chamada inválida.

## 3. Verificar antes de publicar

- [ ] Faça chamadas sintéticas por HTTP e stdio para verificar o schema, um envio de imagem por `message.url` e a rejeição de mídia inválida. Cubra MIME incompatível com o tipo de mensagem ou de cabeçalho, excesso de tamanho agregado e reutilização da chave de idempotência. Confirme que as falhas de validação não despacham mensagens.
- [ ] Rode `npm run test:acceptance:send` com uma revisão Go que inclua o suporte nos campos atuais. Verifique imagem, vídeo, documento, GIF, Status, figurinha, botões e carrossel na mensagem nativa capturada. Envie um WAV como `voice_note` e confira Ogg/Opus com PTT. Registre a revisão Go e os resultados.
- [ ] Rode `npm run check` e `npx wrangler deploy --dry-run`. Quando houver autorização para publicar, confirme as rotas de mídia na revisão Go de destino antes de anunciar o suporte no catálogo WaPilot.
