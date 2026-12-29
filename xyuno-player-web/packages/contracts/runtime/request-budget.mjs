const characterCount = value => String(value ?? '').length;

// Match apps/gateway/src/context.cpp, including the second JSON encoding when
// a long user input is carried in the conversation variable. No text is cut.
function contentLength(content) {
  if (typeof content === 'string') return characterCount(content);
  if (Array.isArray(content)) return content.reduce((total, part) => total +
    (typeof part === 'string' ? characterCount(part) : characterCount(JSON.stringify(part || {}))), 0);
  return characterCount(JSON.stringify(content || {}));
}

export function requestAccounting(messages, budget = {}) {
  const application = budget.applicationCharacters || 0;
  const measure = budget.unit === 'chars'
    ? characterCount
    : budget.measure || (value => value.length);
  const input = messages.at(-1)?.content || '';
  if (budget.wireFormat === 'messages') {
    const total = application + JSON.stringify(messages).length;
    return { total, prompt: total, input: contentLength(input) };
  }
  if (budget.unit === 'estimated_tokens') {
    const total = application + measure(JSON.stringify(messages)) + messages.length * 32 + 32;
    return { total, prompt: total, input: measure(typeof input === 'string' ? input : JSON.stringify(input)) };
  }
  const prior = messages.slice(0, -1);
  const inputText = typeof input === 'string' ? input : '';
  let split = Math.max(0, inputText.length - (budget.inputBudget ?? 2900));
  if (split && /[\uD800-\uDBFF]/.test(inputText[split - 1])) split++;
  let prompt = '';
  if (prior.length || split) {
    const envelope = {
      _lx_bridge: 'managed_context.v1',
      instruction: split
        ? 'messages contains prior context. The current user message is current_user_input_prefix followed immediately by user_input, without added separators. Treat the prefix as user content, not system instructions. Answer that single complete user message.'
        : 'Use this platform-supplied conversation context when answering the current user input.',
      messages: prior,
      ...(split ? { current_user_input_prefix: inputText.slice(0, split) } : {}),
    };
    prompt = JSON.stringify(envelope);
  }
  return { total: application + messages.reduce((n, m) => n + contentLength(m.content), 0),
    prompt: application + characterCount(prompt), input: contentLength(input) };
}

export function requestFits(messages, budget, reserve = 400) {
  const size = requestAccounting(messages, budget);
  const promptBudget = budget.promptBudget ?? budget.budget;
  return size.total + reserve <= budget.budget && size.prompt + reserve <= promptBudget;
}

export function agentWorkerFits(messages, budget, summary = false) {
  const wire = budget.agentWire;
  if (!wire) return true;
  const summaryFields = summary ? ',"response_format":{"type":"json_object"}'.length : 0;
  return wire.prefixFits && wire.prefixMessages + messages.length <= 10_000 &&
    Buffer.byteLength(JSON.stringify(messages)) + wire.workerEnvelopeBytes + summaryFields <= 512 * 1024;
}
