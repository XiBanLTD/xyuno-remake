import { CONTROL_TIMEOUT_MS } from '../../infrastructure/http/control-request.js';
import { requireValue } from '../errors.js';
// Two different failures: no frame in five seconds, or service work not done
// within the existing ten-second handshake/control budget. Repeated frames
// cannot restart either deadline. No business data is sent by this helper.
export function socketAuthentication(socket: {
    readyState: number;
    close(code: number, reason: string): void;
}, expire: () => void) {
    const connectedAt = Date.now(), deadline = connectedAt + CONTROL_TIMEOUT_MS;
    let phase = 'waiting', timer: ReturnType<typeof setTimeout>;
    const close = (code: number, reason: string) => {
        if (phase === 'closed')
            return;
        phase = 'closed';
        clearTimeout(timer);
        expire();
        socket.close(code, reason);
    };
    timer = setTimeout(() => close(1008, 'Authentication required'), 5000);
    return {
        begin() {
            requireValue(phase === 'waiting', 'already_authenticated', '连接已经提交认证。');
            requireValue(Date.now() < connectedAt + 5000, 'authentication_required', '未及时提交认证。', 401);
            phase = 'processing';
            clearTimeout(timer);
            timer = setTimeout(() => close(1013, 'Authentication busy'), Math.max(0, deadline - Date.now()));
        },
        complete() {
            if (phase !== 'processing' || socket.readyState !== 1)
                return false;
            // A busy event loop may resume the identity promise before an overdue
            // timer callback. Check the absolute deadline as well.
            if (Date.now() >= deadline) {
                close(1013, 'Authentication busy');
                return false;
            }
            phase = 'ready';
            clearTimeout(timer);
            return true;
        },
        stop() { phase = 'closed'; clearTimeout(timer); },
    };
}
export const authenticationCloseCode = (error: unknown) => {
    const status = Number((error as {
        status?: unknown;
    } | null)?.status);
    return (status >= 400 && status < 500 && status !== 429) || error instanceof SyntaxError ? 1008 : 1013;
};
