import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
const derive = (password: string, salt: Buffer) =>
  new Promise<Buffer>((resolve, reject) =>
    scrypt(
      password,
      salt,
      64,
      { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)),
    ),
  );
export class AdminPasswords {
  async hash(password: string) {
    const salt = randomBytes(16);
    return [
      'scrypt-32768-8-1',
      salt.toString('hex'),
      (await derive(password, salt)).toString('hex'),
    ].join('$');
  }
  async verify(password: string, encoded?: string) {
    const [algorithm, salt, hash] = (
      encoded ?? 'scrypt-32768-8-1$' + '00'.repeat(16) + '$' + '00'.repeat(64)
    ).split('$');
    if (algorithm !== 'scrypt-32768-8-1' || !salt || !hash)
      throw Error('Unsupported password hash');
    const actual = await derive(password, Buffer.from(salt, 'hex'));
    return (
      timingSafeEqual(actual, Buffer.from(hash, 'hex')) && encoded !== undefined
    );
  }
}
