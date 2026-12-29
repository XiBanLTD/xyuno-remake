import { ApiError } from './api';

const actions: Record<string, string> = {
  login: '1', register: '2', 'email-code': '3', session: '4', exchange: '5', logout: '6', appeal: '7', capabilities: '8',
  'reset-code': '9', 'reset-password': 'A',
};
const phases = { network: '01', timeout: '02', read: '03', json: '04', payload: '05', rejected: '06', initialize: '07', https: '08' };

export function authRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2, '0')).join('');
}

// Fixed code = A + action nibble + phase byte + HTTP status (four hex digits).
// The random request ID joins browser reports to server logs; it is never an identity or credential.
export function authFailure(action: string, phase: keyof typeof phases, requestId: string, error: ApiError) {
  const status = Number.isInteger(error.status) && error.status >= 100 && error.status <= 599 ? error.status : 0;
  const code = `0xA${actions[action] || '0'}${phases[phase]}${status.toString(16).padStart(4, '0').toUpperCase()}`;
  return new ApiError(error.code, `${error.message}\n诊断码：${code}；请求号：${requestId}`, error.status,
    { ...error.details, diagnostic_code: code, request_id: requestId });
}
