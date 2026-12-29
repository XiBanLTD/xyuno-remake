// Deployment rollback for player entries deferred by the 1204 prototype.
// The release condition only changes presentation. Existing APIs stay available to old clients.
export const showLegacyProfileEntries = import.meta.env.VITE_PLAYER_LEGACY_PROFILE_ENTRIES === '1';
