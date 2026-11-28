// Storage interface. The rest of the application only uses these methods, so
// the backend can be replaced (e.g. SQLite) by writing another implementation
// with the same methods. All methods are async.
//
//   init()                                   prepare storage, build indexes
//
//   Conversations (objects described in plan.md, "Conversation file format")
//   listConversations({page, perPage})       -> {items, page, pageCount, total, ...}
//        items: [{id, title, createdAt, updatedAt}] sorted by updatedAt desc
//   getConversation(id)                      -> conversation | null
//   saveConversation(conversation)           create or replace (caller sets updatedAt)
//   deleteConversation(id)                   -> true if it existed
//
//   System prompts {id, name, content, createdAt, updatedAt}
//   listSystemPrompts()                      -> sorted by name
//   getSystemPrompt(id)                      -> prompt | null
//   saveSystemPrompt({id?, name, content})   -> saved prompt (new id if none)
//   deleteSystemPrompt(id)                   -> true if it existed
//   seedSystemPrompts([{name, content}])     write these prompts only if no
//                                            system prompt was ever stored
//                                            -> true if written
//
//   Attachments {id, name, type, size, kind, createdAt}: files kept apart
//   from the conversation JSON. Uploads wait in a pending area (conversation
//   null) until a message is sent with them.
//   saveAttachment({name, type, kind, data: Buffer}) -> meta (pending)
//   getAttachment(conversationId|null, id)   -> meta | null
//   getAttachmentData(conversationId|null, id) -> Buffer | null
//   claimAttachments(conversationId, ids)    pending -> conversation, -> metas
//                                            (StorageError if one is unknown)
//   releaseAttachments(conversationId, ids)  conversation -> pending (stop,
//                                            error), -> metas
//   deletePendingAttachment(id)              -> true if it existed
//   copyAttachments(fromId, toId, ids)       (branch) missing files skipped
//   deleteAttachments(conversationId)        all files of a conversation
//   cleanAttachments({pendingMaxAgeMs})      remove old pending uploads and
//                                            files of unknown conversations
//                                            -> number removed
//
//   Misc
//   getLastSettings() / saveLastSettings(settings)   settings for new conversations
//   getModelsCache() / saveModelsCache(data)          raw /models response + fetch date
//
// Errors: StorageError for invalid input or unreadable data.

import { JsonFileStorage } from './json-files.js';

export { StorageError, isValidId } from './json-files.js';

export function createStorage(config) {
  return new JsonFileStorage(config.dataDir);
}
