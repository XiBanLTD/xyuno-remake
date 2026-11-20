// Existing callers keep their connection-taking entry points during composition migration.
export { ConversationsFacade as ConversationsService, idleConversation, touch } from '../../src/runtime/conversations.js';
