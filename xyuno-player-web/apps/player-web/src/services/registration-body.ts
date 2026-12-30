export type RegistrationIdentity = 'xiaohongshu_id' | 'invitation';

/** v1 `POST /auth/register` fields. One identity (Xiaohongshu ID or invitation code), and an optional friend code that is bound inside the registration. */
export function registrationBody(input: {
  email: string; password: string; code?: string; identityMode: RegistrationIdentity; identity: string; legalVersion: string; friendCode?: string;
}) {
  return {
    email: input.email,
    password: input.password,
    ...(input.code === undefined ? {} : { code: input.code }),
    [input.identityMode]: input.identity.trim(),
    ...(input.friendCode?.trim() ? { friend_code: input.friendCode.trim().toLowerCase() } : {}),
    consent: { terms: true, privacy: true, adult: true, version: input.legalVersion },
  };
}
