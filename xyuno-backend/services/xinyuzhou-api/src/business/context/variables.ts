export interface VariableSnapshot {
    kind?: string;
    name?: string;
    work_snapshot?: {
        content?: {
            variables?: unknown;
        };
    };
    content?: {
        variables?: unknown;
    };
}
interface VariableDefinition {
    key: string;
    type: string;
    label?: string;
    description?: string;
    mutable?: boolean;
    default?: unknown;
    min?: number;
    max?: number;
    enum?: unknown[];
}
import { BusinessError, fields, requireValue, text } from '../rules.js';
// Role/story cards may declare a small, explicit state schema.  The schema is
// part of the work snapshot, while the values live in conversation_states.
// Keeping these two things separate lets editing a card affect new sessions
// without silently changing an existing conversation.
const keyPattern = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const types = new Set(['string', 'number', 'integer', 'boolean']);
function definitionEntries(snapshot: VariableSnapshot) {
    const raw = snapshot?.work_snapshot?.content?.variables ??
        snapshot?.content?.variables ?? {};
    requireValue(raw && typeof raw === 'object' && !Array.isArray(raw), 'invalid_variables', '玩法变量必须是对象。');
    const entries = Object.entries(raw);
    requireValue(entries.length <= 32, 'invalid_variables', '玩法变量最多 32 个。');
    return entries.map(([key, value]) => {
        requireValue(keyPattern.test(key), 'invalid_variables', `变量名无效：${key}。`);
        requireValue(value && typeof value === 'object' && !Array.isArray(value), 'invalid_variables', `变量 ${key} 的定义无效。`);
        // Keep the declaration deliberately small.  Unknown fields are rejected so
        // a typo cannot silently change the rules the model sees.
        try {
            try {
                fields(value, [
                    'label',
                    'type',
                    'description',
                    'default',
                    'min',
                    'max',
                    'enum',
                    'mutable',
                ]);
            }
            catch (error) {
                if (error instanceof BusinessError && error.code === 'unknown_field')
                    throw new BusinessError('invalid', 'invalid_variables', `变量 ${key} 包含未支持的字段。`);
                throw error;
            }
        }
        catch (error) {
            // Expose schema errors through the variables API namespace rather than
            // leaking the generic request field error to role-card editors.
            if (error instanceof BusinessError && error.code === 'unknown_field')
                throw new BusinessError('invalid', 'invalid_variables', error.message);
            throw error;
        }
        const type = value.type || 'string';
        requireValue(typeof type === 'string' && types.has(type), 'invalid_variables', `变量 ${key} 类型无效。`);
        requireValue(value.mutable === undefined || typeof value.mutable === 'boolean', 'invalid_variables', `变量 ${key} 的 mutable 必须是布尔值。`);
        requireValue(value.label === undefined || typeof value.label === 'string', 'invalid_variables', `变量 ${key} 的 label 必须是文本。`);
        requireValue(value.description === undefined || typeof value.description === 'string', 'invalid_variables', `变量 ${key} 的 description 必须是文本。`);
        const definition: VariableDefinition = {
            key,
            label: text(value.label ?? key, `${key}.label`, 80, true),
            type,
            description: text(value.description ?? '', `${key}.description`, 500),
            mutable: value.mutable !== false,
            default: value.default,
        };
        if (value.min !== undefined)
            requireValue((type === 'number' || type === 'integer') &&
                typeof value.min === 'number' &&
                Number.isFinite(value.min) &&
                (type !== 'integer' || Number.isSafeInteger(value.min)), 'invalid_variables', `变量 ${key} 的最小值无效。`);
        if (value.max !== undefined)
            requireValue((type === 'number' || type === 'integer') &&
                typeof value.max === 'number' &&
                Number.isFinite(value.max) &&
                (type !== 'integer' || Number.isSafeInteger(value.max)), 'invalid_variables', `变量 ${key} 的最大值无效。`);
        if (value.min !== undefined && value.max !== undefined)
            requireValue((value.min as number) <= (value.max as number), 'invalid_variables', `变量 ${key} 的范围无效。`);
        definition.min = value.min as number | undefined;
        definition.max = value.max as number | undefined;
        if (value.enum !== undefined) {
            requireValue(Array.isArray(value.enum) &&
                value.enum.length > 0 &&
                value.enum.length <= 50, 'invalid_variables', `变量 ${key} 的枚举无效。`);
            try {
                for (const item of value.enum)
                    checkValue({ key, type }, item);
            }
            catch (error) {
                if (error instanceof BusinessError && error.code === 'invalid_variable_value')
                    throw new BusinessError('invalid', 'invalid_variables', error.message);
                throw error;
            }
            definition.enum = [...value.enum];
        }
        if (value.default !== undefined) {
            try {
                checkValue(definition, value.default);
            }
            catch (error) {
                if (error instanceof BusinessError && error.code === 'invalid_variable_value')
                    throw new BusinessError('invalid', 'invalid_variables', error.message);
                throw error;
            }
        }
        return definition;
    });
}
function checkValue(definition: VariableDefinition, value: unknown) {
    if (definition.type === 'string')
        requireValue(typeof value === 'string' && value.length <= 1000, 'invalid_variable_value', `变量 ${definition.key} 必须是短文本。`);
    if (definition.type === 'boolean')
        requireValue(typeof value === 'boolean', 'invalid_variable_value', `变量 ${definition.key} 必须是布尔值。`);
    if (definition.type === 'number')
        requireValue(typeof value === 'number' && Number.isFinite(value), 'invalid_variable_value', `变量 ${definition.key} 必须是数字。`);
    if (definition.type === 'integer')
        requireValue(Number.isSafeInteger(value), 'invalid_variable_value', `变量 ${definition.key} 必须是整数。`);
    if (definition.min !== undefined && typeof value === 'number')
        requireValue(value >= definition.min, 'invalid_variable_value', `变量 ${definition.key} 小于允许的最小值。`);
    if (definition.max !== undefined && typeof value === 'number')
        requireValue(value <= definition.max, 'invalid_variable_value', `变量 ${definition.key} 超过允许的最大值。`);
    if (definition.enum)
        requireValue(definition.enum.includes(value), 'invalid_variable_value', `变量 ${definition.key} 不在允许的枚举中。`);
}
export function variableDefinitions(snapshot: VariableSnapshot) {
    return definitionEntries(snapshot);
}
export function initialVariables(snapshot: VariableSnapshot) {
    const values: Record<string, unknown> = {};
    for (const definition of definitionEntries(snapshot)) {
        if (definition.default !== undefined)
            checkValue(definition, definition.default);
        if (definition.default !== undefined)
            values[definition.key] = definition.default;
    }
    return values as Record<string, unknown>;
}
export function validateVariables(snapshot: VariableSnapshot, values: unknown = {}) {
    requireValue(values && typeof values === 'object' && !Array.isArray(values), 'invalid_state', '玩法变量状态必须是对象。');
    const definitions = new Map(definitionEntries(snapshot).map((x) => [x.key, x]));
    for (const [key, value] of Object.entries(values)) {
        const definition = definitions.get(key);
        requireValue(!!definition, 'invalid_variable', `未声明的玩法变量：${key}。`);
        checkValue(definition, value);
    }
    return values as Record<string, unknown>;
}
function stripStateTags(textValue: unknown) {
    return String(textValue)
        // For an unterminated marker, discard the remainder of that marker too;
        // otherwise the machine JSON would leak into the user-visible reply.
        .replace(/\s*<state\b[^>]*>[\s\S]*?(?:<\/state\s*>|$)\s*/gi, '')
        .replace(/<\/?state\b[^>]*>/gi, '')
        .trim();
}
export function stripVariableOutput(output: unknown = '') {
    const textValue = String(output);
    return stripStateTags(textValue);
}
function stateMarker(output: unknown) {
    const textValue = String(output);
    const openings = [...textValue.matchAll(/<state\b[^>]*>/gi)];
    const closings = [...textValue.matchAll(/<\/state\s*>/gi)];
    const blocks = [...textValue.matchAll(/<state\b[^>]*>[\s\S]*?<\/state\s*>/gi)];
    const hasOpening = openings.length > 0;
    const hasClosing = closings.length > 0;
    if (!hasOpening && !hasClosing)
        return { block: null, malformed: false };
    // Some providers stop immediately after a complete JSON object and omit
    // the closing XML token. Recover only this unambiguous tail form. The
    // payload is still parsed and fully validated below; anything with trailing
    // prose, incomplete JSON, or multiple markers remains rejected.
    if (openings.length === 1 && closings.length === 0) {
        const opening = openings[0];
        const payload = textValue.slice(opening.index + opening[0].length);
        if (payload.trim())
            return { block: `${opening[0]}${payload}</state>`, malformed: false, recovered: true };
    }
    return {
        block: blocks.length === 1 ? blocks[0][0] : null,
        malformed: blocks.length !== 1 ||
            openings.length !== 1 ||
            closings.length !== 1,
    };
}
// The model may append one machine-readable marker. It is deliberately not
// a platform instruction: only declared mutable variables can be changed.
export function applyVariableOutput(snapshot: VariableSnapshot, currentState: {
    variables?: Record<string, unknown>;
    [key: string]: unknown;
} = {}, output = '') {
    const definitions = variableDefinitions(snapshot);
    const marker = stateMarker(output);
    if (!marker.block)
        return {
            text: marker.malformed ? stripVariableOutput(output) : output,
            state: currentState,
            changed: false,
            ...(marker.malformed ? { error: 'invalid_variable_output' } : {}),
        };
    // A card without variables remains compatible with ordinary text prompts,
    // but protocol markup is never allowed into user-visible text.
    if (!definitions.length)
        return { text: stripVariableOutput(output), state: currentState, changed: false };
    const match = /<state\b[^>]*>([\s\S]*?)<\/state\s*>/i.exec(marker.block);
    const state = { ...currentState, variables: { ...(currentState.variables || {}) } };
    try {
        const parsed = JSON.parse(match![1].trim());
        const patch = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed.set && typeof parsed.set === 'object' ? parsed.set : parsed)
            : null;
        requireValue(patch && !Array.isArray(patch), 'invalid_variable_output', '玩法变量输出必须是 JSON 对象。');
        const map = new Map(definitions.map((x) => [x.key, x]));
        for (const [key, value] of Object.entries(patch)) {
            const definition = map.get(key);
            requireValue(!!definition, 'invalid_variable_output', `模型修改了未声明的变量：${key}。`);
            requireValue(definition.mutable, 'invalid_variable_output', `变量 ${key} 不允许由模型修改。`);
            checkValue(definition, value);
            state.variables[key] = value;
        }
        validateVariables(snapshot, state.variables);
        return {
            text: stripVariableOutput(output),
            state,
            changed: Object.keys(patch).length > 0,
        };
    }
    catch (error) {
        // Preserve the answer, but never expose protocol markup or apply a partial
        // mutation. The maintenance error is recorded by the job result.
        return {
            text: stripVariableOutput(output),
            state: currentState,
            changed: false,
            error: error instanceof BusinessError ? error.code : 'invalid_variable_output',
        };
    }
}
