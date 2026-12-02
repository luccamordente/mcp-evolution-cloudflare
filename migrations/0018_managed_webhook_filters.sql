UPDATE event_subscriptions
SET arguments_json = json_object('connectionId', connection_id, 'conversationIds', json_array(conversation_id))
WHERE destination_id IS NOT NULL AND conversation_id IS NOT NULL
  AND CASE WHEN json_valid(arguments_json) THEN
    json_extract(arguments_json, '$.connectionId') = connection_id
    AND json_extract(arguments_json, '$.conversationId') = conversation_id
    AND NOT EXISTS (
      SELECT 1 FROM json_each(arguments_json) WHERE key NOT IN ('connectionId', 'conversationId')
    )
    ELSE 0 END;
