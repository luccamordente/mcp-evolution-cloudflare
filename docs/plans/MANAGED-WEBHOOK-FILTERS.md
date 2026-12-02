# Filters for managed webhooks

`manage_webhook_subscription` currently accepts one connection and one conversation per subscription. Replace `filter.conversationId` with `filter.conversationIds` and add optional `keywords` and `mentions`. The same filter applies to incoming and outgoing messages. This change is scoped to managed webhooks.

## Tool contract

Example `filter` for `subscribe` with synthetic IDs:

```json
{
  "connectionId": "c2145b42-9007-4e97-bd58-2a1bc67504bd",
  "conversationIds": ["120363000000000001@g.us", "15550100201"],
  "keywords": ["invoice", "payment due"],
  "mentions": ["15550100202@s.whatsapp.net"]
}
```

- `conversationIds` is required and accepts 1–25 IDs on one owned connection. Accept the tool’s current direct-chat and group ID formats. Match group IDs exactly. Use verified alternate IDs only for direct-chat matching.
- `keywords` is optional and accepts 1–20 literal strings of up to 100 Unicode code points each after trimming. Match case-insensitive substrings in the full text or caption after Unicode NFC normalization. Accents remain significant. A message without text or a caption cannot satisfy this criterion.
- `mentions` is optional and accepts 1–20 user IDs. Match the structured WhatsApp mention list on the message itself. Accept phone numbers, phone JIDs and LIDs. Match phone numbers and equivalent phone JIDs after normalization. Match LIDs exactly unless verified metadata explicitly links the mentioned user’s aliases. Typed `@name` text, authorship and mentions in quoted messages do not satisfy this criterion. Use `keywords` to match literal `@bot` text.
- An event must match a listed conversation and at least one entry in each optional list supplied. Omit both optional lists to receive every eligible message in the listed conversations. Reject empty lists, blank items, invalid IDs, unknown properties and the old singular field.
- Sort and deduplicate normalized lists. The same grant, URL and canonical filter renew the same subscription. A change to the canonical filter creates a distinct subscription. To reuse a supplied signing key, unsubscribe the old subscription first. To run both filters at once, use separate signing keys.

## Implementation and release

1. Update the strict schema and effective-filter response in `src/lib/webhook-subscription-tool.ts`. Share canonicalization and matching rules between the tool and event selection. Validate filter data read from storage and skip malformed managed filters. Preserve credential options, expiry and cancellation behavior.
2. Store the canonical filter in `event_subscriptions.arguments_json` and write its conversation list to the existing `webhook_destinations.conversation_ids` in the same transaction. Keep the first canonical ID in `event_subscriptions.conversation_id` to satisfy the current D1 constraint. Use the full destination list for managed conversation selection and the existing single-column selector for native events. Add a one-time data backfill that wraps existing managed conversation IDs in a list. Preserve subscription IDs, grants, credentials and expiry. Retain the current ID calculation for singleton filters without content criteria so those subscriptions can renew using the new input schema.
3. In `src/lib/event-deliveries.ts`, select by connection and conversation before applying keyword and mention checks to the validated event. Run the checks before serializing delivery bodies or publishing queue jobs. Reuse structured mention data for matching and payload projection. Preserve authorization checks at selection and dispatch, message deduplication and the callback size limit. Keep filter values out of delivery logs. A normalized membership table would add writes and migration work. The existing bounded JSON list covers the scope of this release.
4. Update the subscription dashboard to show the full managed conversation list. Update `docs/TOOLS.md`, `docs/ARCHITECTURE.md`, and the MCP tool and service descriptions. Refresh the connected client catalog and verify the new input schema through `tools/list`. [MCP tool discovery specification](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
5. Apply the data backfill before publishing the new Worker. Verify the migration against a copy of the old schema and confirm active subscription counts and remaining lifetimes after cutover. Use a controlled destination for the smoke test. If a rollback is required, restore a version that enforces the new filters. Before restoring a Worker that only understands the singular filter, stop subscriptions with multiple conversations or content criteria so their filters cannot be bypassed.

## Acceptance tests

Extend the managed webhook suite to call the tool over MCP, send synthetic observations through webhook ingress, and inspect D1, the queue and a controlled receiver.

| Case | Expected result |
| --- | --- |
| Discovery and input validation | The schema advertises all three lists. It accepts valid single- and multi-conversation requests and rejects empty lists, invalid IDs, size-limit violations and the old singular field. Invalid requests create no subscription. |
| Conversation selection | Events from either listed conversation are delivered. Events from an unlisted conversation or another connection are skipped. A group participant listed as a direct chat does not match the group. Verified direct-chat aliases match in both directions. |
| Keyword selection | Any listed literal matches regardless of case. Composed and decomposed Unicode match after normalization. Accents and punctuation remain meaningful. Matches beyond 2,000 characters and in media captions work. A textless attachment does not match. |
| Mention selection | An actual structured mention matches a listed user, including equivalent phone and phone-JID forms. An unrelated LID, a typed `@name`, the author, and a mention in quoted content do not match on their own. Missing metadata does not match. |
| Combined filters and direction | With all three lists present, messages must match each list. Test a positive and a miss for each list using both `message.received` and `message.sent`. Omitted content criteria admit every eligible event in the selected conversations. |
| Delivery boundary and isolation | A miss stores no delivery body and publishes no queue job. A matching message seen through both live and API observations produces one delivery per matching subscription. A native subscription for the same conversation still receives its normal inbound preview. Revoked grants and foreign owners receive nothing. |
| Identity and backfill | Reordered lists, duplicates and equivalent IDs renew the same subscription. A different canonical filter creates a distinct subscription. Backfill prior managed rows and verify the same IDs, filters, credentials and expiry. Re-run the backfill to verify that it is safe to repeat. |
| Lifecycle and dashboard | The dashboard lists every selected conversation and can stop the subscription. Verify unsubscribe by ID, existing credential settings, signing key reuse after cancellation, finite and indefinite expiry, and oversized payload handling. |

Run `npm run check` and the existing managed delivery acceptance suite. For the release smoke test, observe a match and a miss in the authorized WaPilot group with a controlled receiver. Verify the accepted callback type and that the miss never reaches the receiver.
