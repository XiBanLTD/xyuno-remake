export interface AccountProfile {
  id: string;
  display: Record<string, unknown>;
  preferences: Record<string, unknown>;
  profile_settings: Record<string, unknown>;
  revision: number;
}
export interface ProfileFact {
  id: string; account_id: string; category: string; fact: string;
  source_message_ids: unknown; status: string; revision: number; updated_at: Date;
}
export interface AccountsRepository {
  lockAccount(id: string): Promise<AccountProfile>;
  /** Facts that are not deleted, by id; only ids after `after` when given. */
  listFactPage(accountId: string, after: string | null, limit: number): Promise<ProfileFact[]>;
  lockFact(accountId: string, id: string): Promise<ProfileFact | undefined>;
  setContactPhone(id: string, phone: string | null): Promise<void>;
  updatePreferences(id: string, preferences: Record<string, unknown>, display: Record<string, unknown>): Promise<Pick<AccountProfile, 'id' | 'display' | 'preferences' | 'revision'> | undefined>;
  updateSettings(id: string, settings: Record<string, unknown>): Promise<{ settings: Record<string, unknown>; revision: number } | undefined>;
  updateFact(id: string, fact: string, status: string): Promise<ProfileFact | undefined>;
}
