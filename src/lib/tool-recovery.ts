import { observationRecovery } from './message-observation';
import type { McpToolError } from './mcp';

export interface ErrorRecovery {
  action: 'retry_read' | 'correct_arguments' | 'select_connection' | 'inspect_message' | 'reconcile_send' | 'reauthorize' | 'contact_operator' | 'stop';
  tool?: 'search_connections' | 'search_contacts' | 'search_groups' | 'search_messages' | 'get_message' | 'send_message';
  retryAfterMs?: number;
  steps: string[];
}

export function recoveryFor(error: Pick<McpToolError, 'code' | 'operation' | 'status' | 'retryable'>): ErrorRecovery {
  const { code, operation, status } = error;
  switch (code) {
    case 'message_revoked':
      return { action: 'stop', steps: ['WaPilot retained a deletion marker for this message. The original message content is unavailable.'] };
    case 'message_content_pending': return observationRecovery();
    case 'responses_unavailable':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Read the same message as application/json without the response include to retrieve the poll or event itself.', 'Report that responses are unavailable; this is not evidence of zero votes or RSVPs. Do not invent a response endpoint or infer participant choices.', 'If responses are essential, ask the user to check the conversation or ask the WaPilot operator to investigate retained response access.'] };
    case 'attachment_link_invalid': case 'attachment_link_expired':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Generate a fresh link by reading the same message with include: ["attachments"]. Use the returned downloadUrl exactly as provided.', 'Download before expiresAt. Repeating an invalid or expired URL will not restore access.'] };
    case 'attachment_links_unavailable': case 'attachment_configuration_error':
      return { action: 'contact_operator', tool: 'get_message', steps: ['Ask the WaPilot operator to repair attachment access or the public download address.', 'Use the original attachment MIME or application/octet-stream to request an embedded binary resource if direct retrieval is available.', 'Preserve the message metadata; do not ask the user for service secrets.'] };
    case 'attachment_not_found': case 'attachment_source_unavailable':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Read the same message as application/json with include: ["attachments"] to inspect current attachment indices and availability.', 'If the source is unavailable, ask the user for the original file or another retained copy. Metadata does not guarantee that the file is still downloadable.'] };
    case 'attachment_download_failed':
      if (status === 401 || status === 403) return { action: 'contact_operator', steps: ['File storage refused access. Ask the WaPilot operator to repair the retained file source or ask the user for another copy.', 'Reauthorizing MCP or reconnecting WhatsApp does not repair a rejected storage URL. Preserve the available message metadata.'] };
      if (status === 404 || status === 410) return { action: 'inspect_message', tool: 'get_message', steps: ['The attachment source is unavailable. Inspect current attachments on the same message, or ask the user for the original file.', 'A new WaPilot link does not recreate a missing source file. Do not repeatedly download the same missing file.'] };
      break;
    case 'request_deadline_exceeded': case 'dependency_timeout':
      if (!error.retryable && operation !== 'send_message') return { action: 'inspect_message', tool: 'get_message', steps: ['Retrieve application/json with include: ["attachments"] and use an available reader or transcription service for the original file.', 'For another explicit processing attempt, allow at least 6 minutes for audio or 90 seconds for PDF in the MCP client. Avoid automatically repeating processing.'] };
      break;
    case 'invalid_options':
      return { action: 'correct_arguments', steps: ['Correct the fields identified in message and validationIssues; omit unsupported fields rather than guessing values.', operation === 'search_messages' ? 'Use offset >= 0, limit 1..50, and offset + limit <= 200. Narrow conversationId or text instead of increasing the window.' : 'Check this tool\'s input schema for allowed values and field combinations, then retry the corrected request.'] };
    case 'incompatible_include':
      return { action: 'correct_arguments', tool: 'get_message', steps: ['Remove the incompatible include. Read the same message as application/json to inspect its type.', 'Use transcript only for audio, document-text and metadata only for PDFs, poll-responses only for polls, and event-responses only for events.'] };
    case 'reaction_forward_unsupported':
      return { action: 'correct_arguments', tool: 'get_message', steps: ['To forward the original message, use get_message to verify the target and provide that message ID as the forwarding source.'] };
    case 'reactions_unavailable':
      return { action: 'contact_operator', steps: ['Use the returned message data and report the reaction list as unavailable. Ask the WaPilot operator to check reaction access if needed.'] };
    case 'incompatible_encoding_format':
      return { action: 'correct_arguments', tool: 'get_message', steps: ['Request application/json with include: ["attachments"] for the same message to inspect attachment indices and MIME types.', 'Use the original MIME or application/octet-stream for a file. Use image/* for supported images or PDF pages. Use include: ["transcript"] for audio or ["document-text"] for PDF text.'] };
    case 'connection_not_found': case 'no_default_connection': case 'multiple_default_connections':
      return { action: 'select_connection', tool: 'search_connections', steps: ['Call search_connections and choose a returned connection belonging to the user.', 'Pass its internal UUID in options.connectionId. A phone number, group JID, or instance ID is not a connection UUID.', 'If no connection is available, ask the user to connect WhatsApp through WaPilot.'] };
    case 'message_not_found': case 'message_content_unavailable':
      return { action: 'inspect_message', tool: 'search_messages', steps: ['Search the intended conversation on the same connection and reuse an exact returned message ID.', 'If content is no longer available, ask the user to provide the original message or file through an available channel.', 'Partial history and missing content do not prove deletion, non-delivery, or absence of activity.'] };
    case 'send_in_progress': case 'send_result_unknown': case 'idempotency_conflict': case 'send_action_conflict':
      return { action: 'reconcile_send', tool: 'get_message', steps: [code === 'idempotency_conflict' ? 'This action key already identifies different send arguments. Inspect the earlier action before deciding whether a separate send is intended.' : 'An earlier send is pending or unconfirmed. Do not send again or change the action key to bypass this state.', 'If a message ID is known, call get_message with it. Otherwise omit messageId and use the same options.connectionId and options.idempotencyKey to inspect the send record.', 'A missing or expired record does not prove the message was not sent. Resolve uncertainty with the user before another send.'] };
    case 'send_idempotency_unavailable':
      return { action: operation === 'send_message' ? 'contact_operator' : 'reconcile_send', tool: 'get_message', steps: ['WaPilot cannot access the send safety record. Do not bypass deduplication by removing or changing the key.', 'Retry the status lookup later with the same connection and key. If it remains unavailable, ask the WaPilot operator to restore the service.', 'dispatchState: not_started confirms only that this attempt stopped before dispatch; it does not settle any earlier attempt.'] };
    case 'insufficient_scope':
      if (operation === 'submit_feedback') return { action: 'reauthorize', steps: ['Reconnect the MCP client with permission to send feedback to WaPilot (mcp:write).'] };
      if (operation === 'update_contact') return {action:'reauthorize',steps:['Reconnect the MCP client with permission to change contacts (mcp:write).']};
      if (operation === 'update_message') return { action: 'reauthorize', steps: ['Reconnect the MCP client with permission to update WhatsApp messages (mcp:write).'] };
      return { action: 'reauthorize', steps: ['Reconnect the MCP client and grant WaPilot permission to send messages (mcp:write).', 'After authorization, confirm the intended recipient and content before submitting the send.'] };
    case 'feedback_conflict':
      return { action: 'correct_arguments', steps: ['To recover the earlier feedback reference, reuse the original category, text, and key. Generate a fresh key only for a separately approved submission.'] };
    case 'feedback_unavailable':
      return { action: 'stop', steps: ['If you retry this approved submission, reuse the same idempotencyKey, category, and message. Report that the submission is unconfirmed until WaPilot returns a feedback ID.'] };
    case 'feedback_account_inactive':
      return { action: 'contact_operator', steps: ['Ask the WaPilot team to check access for this account.'] };
    case 'no_document_text': case 'document_text_too_large': case 'document_conversion_failed':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Use include: ["metadata"] for bounded PDF text chunks and page information, or encodingFormat: "image/*" to inspect selected pages.', 'For scans or visual content, inspect the returned images or retrieve the original PDF for an available external reader. WaPilot text extraction does not perform OCR.', 'Avoid automatically repeating the failed whole-document extraction.'] };
    case 'document_reading_unavailable': case 'transcription_unavailable':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Retrieve the message as application/json with include: ["attachments"] to obtain the original file when available.', 'Use an available client-side reader or transcription service, or ask the user to provide the needed content.', 'Ask the WaPilot operator to enable this processing capability. Repeating the same processing request will not enable it.'] };
    case 'no_speech': case 'transcription_failed':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Retrieve the original audio with include: ["attachments"] or its original MIME, then listen or use an available transcription service.', 'No transcript does not prove that the audio is silent. Ask the user for clarification if speech cannot be recovered.', 'Do not automatically repeat transcription; allow at least 6 minutes in the client for a new explicit attempt.'] };
    case 'document_unavailable': case 'audio_unavailable':
      return { action: 'inspect_message', tool: 'get_message', steps: ['Use the message metadata already returned. If needed, request application/json with include: ["attachments"] to inspect the original file and MIME type.', code === 'document_unavailable' ? 'PDF reading requires an available valid PDF file. If it cannot be read, retrieve the original for an available external reader or ask the user for another copy.' : 'Transcription requires an available audio file. Retrieve the original for an available player or ask the user for another copy.', 'If storage access is refused or not approved, ask the WaPilot operator to repair it. Repeating processing does not recreate a missing file.'] };
    case 'pdf_invalid': case 'pdf_limit': case 'pdf_page_unavailable':
      return { action: 'correct_arguments', tool: 'get_message', steps: ['For rendering limits, request one physical page (numbered from 1), use preset: "preview", or select a smaller crop within that page.', 'Use include: ["metadata"] to inspect available pages. For invalid or unsupported PDFs, retrieve the original file and use an available external reader.', 'A failed page is unavailable, not blank. Do not claim visual coverage for pages that were not inspected.'] };
    case 'media_too_large':
      return { action: operation === 'send_message' ? 'correct_arguments' : 'inspect_message', steps: [operation === 'send_message' ? 'Provide a smaller attachment within the configured byte limit. This validation failure does not authorize a different recipient or content.' : 'The file exceeds the service byte limit. Repeating this download or using its signed link will not bypass that limit.', 'Ask the user for a smaller file or an authorized alternative source. Changing PDF page options does not reduce the original file download size.'] };
    case 'invalid_base64': case 'media_origin_not_allowed':
      return { action: operation === 'send_message' ? 'correct_arguments' : 'contact_operator', steps: [code === 'invalid_base64' ? 'Supply a valid data:<mime>;base64,<bytes> value in the indicated media URL field. Use the actual file bytes and a MIME type supported by that field.' : operation === 'send_message' ? 'Use Base64 file bytes where this message kind permits them, or ask the WaPilot operator to approve the exact HTTPS media origin.' : 'Ask the WaPilot operator to approve the retained file\'s exact HTTPS origin for this media type. Do not invent a replacement URL or pass credentials.', operation === 'send_message' ? 'Correct the media input before making another send attempt.' : 'Until access is repaired, use the available metadata or ask the user to provide the file through another authorized channel.'] };
    case 'request_cancelled':
      return { action: 'stop', steps: ['The request was cancelled. Preserve any partial data already returned and stop automatic retries.', 'Start another read only when the user still wants it. Cancellation of a send does not prove that dispatch was prevented.'] };
    case 'connection_credentials_unavailable': case 'unexpected_error':
      return { action: 'contact_operator', steps: ['Ask the WaPilot operator to investigate using the operation and error code; do not request or expose connection credentials.', 'Preserve partial results. Avoid repeating the same failing request until the cause is understood.'] };
  }
  if (operation === 'send_message') return { action: 'reconcile_send', tool: 'get_message', steps: ['Check dispatchState before taking further action. If it is unconfirmed, the message may already have been sent.', 'Inspect get_message using the known message ID or the same connection and idempotency key. Do not automatically resend or switch keys.', 'If dispatchState is not_started, correct the reported cause before an explicit new attempt.'] };
  if (status === 401 || status === 403) return { action: 'select_connection', tool: 'search_connections', steps: ['Call search_connections with options.include: ["status"] to check the selected connection.', 'Ask the user to reconnect that WhatsApp account through WaPilot. If live status also fails, ask the operator to repair the connection.', 'Do not supply credentials in tool arguments or treat this connection failure as a request for a new MCP token.'] };
  if (error.retryable) return { action: 'retry_read', retryAfterMs: 5000, steps: ['Wait at least 5 seconds, then retry this read once with the same identifiers.', 'If it still fails, retrieve application/json without optional processing where possible and report the unavailable part. Avoid an unbounded retry loop.'] };
  if (operation === 'search_contacts' || operation === 'search_groups' || operation === 'search_messages' || operation === 'search_connections') return { action: 'correct_arguments', tool: operation, steps: ['Reset options.offset to 0 and use the smallest relevant query or filters. Verify options.connectionId using search_connections.', 'If a valid search still fails, ask the WaPilot operator to investigate using the operation and HTTP status. Do not guess message IDs or recipients.'] };
  return { action: 'inspect_message', tool: 'get_message', steps: ['Retrieve application/json with include: ["attachments"] for the same message to inspect available metadata and original-file access.', 'If the source file is unavailable or its origin is not approved, ask the user for the file or the WaPilot operator to repair access.', 'For images, native display supports JPEG, PNG, and WebP. Other files may still be retrieved as original binary resources.'] };
}
