export interface DeviceSecrets {
  issue(): { keyId: string; key: string; digest: string; ciphertext: Uint8Array };
  encrypt(keyId: string, key: string): Uint8Array;
  decrypt(keyId: string, ciphertext: Uint8Array, digest: string): string;
  digest(key: string): string;
}
