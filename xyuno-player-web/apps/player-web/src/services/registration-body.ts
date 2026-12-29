export type RegistrationIdentity = 'xiaohongshu_id' | 'invitation';

/** v1 `POST /auth/register` fields. One identity (Xiaohongshu ID or invitation code), never `friend_code`. */
export function registrationBody(input: {
  email: string; password: string; code?: string; identityMode: RegistrationIdentity; identity: string; legalVersion: string;
}) {
  return {
    email: input.email,
    password: input.password,
    ...(input.code === undefined ? {} : { code: input.code }),
    [input.identityMode]: input.identity.trim(),
    consent: { terms: true, privacy: true, adult: true, version: input.legalVersion },
  };
}
