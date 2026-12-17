export const generationNotificationsPath = '/internal/v1/generation-reviews/result-notifications';

export interface GenerationResultNotice {
    event_id: string;
    case_id: string;
    attempt_id: string;
    order_revision: number;
}

export interface GenerationNotificationRequest {
    ids: string[];
    acknowledge: string[];
}

export type GenerationNotificationExchange = (
    tenant: string, node: string, request: GenerationNotificationRequest,
) => Promise<{items: GenerationResultNotice[]}>;
