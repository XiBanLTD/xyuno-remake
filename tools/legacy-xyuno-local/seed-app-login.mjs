// Run via provision-app.sh inside the isolated Compose webapp2 container.
import {readFileSync} from 'node:fs';
import {Database} from '../../webapp2/backend/db/database.mjs';
import {IdentityService} from '../../webapp2/backend/auth/identity.mjs';
import {passwordHash, passwordMatches} from '../../webapp2/backend/auth/email.mjs';
import {serviceCredential} from '../../webapp2/backend/inference/credentials.mjs';

const email = 'xyuno-app-test@qq.com';
const [password, keyRecord] = readFileSync(0, 'utf8').trimEnd().split('\n');
const {api_key: sk} = JSON.parse(keyRecord);
if (!/^[a-f0-9]{32}$/.test(password)) throw new Error('Expected the original generated App password');
const credential = serviceCredential(process.env.WEBAPP2_SERVICE_TOKEN_FILE);
const db = new Database({
  host:'db', port:5432, database:'xyuno', user:'xyuno',
  password:readFileSync('/run/secrets/db_password', 'utf8').trim(),
});
try {
  const identity = new IdentityService(db, process.env.WEBAPP2_UPSTREAM);
  const account = await identity.authenticate({headers:{authorization:'Bearer ' + sk}});
  if (account.tenant_id !== 'xyuno-admin-test' || account.upstream_user_id !== 'app-tester' ||
      account.product_status !== 'active') throw new Error('Test key has a different or inactive owner');
  await db.transaction(async client => {
    const {rows:[existing]} = await client.query('SELECT account_id,password_hash,credential FROM email_accounts WHERE email=$1 FOR UPDATE', [email]);
    if (existing) {
      if (existing.account_id !== account.id || credential.open(existing.credential) !== sk ||
          !await passwordMatches(password,existing.password_hash)) throw new Error('Existing email binding differs; no credential was changed');
      return;
    }
    await client.query("INSERT INTO auth_identities(provider,subject,account_id) VALUES('email',$1,$2)", [email, account.id]);
    await client.query(`INSERT INTO email_accounts(email,account_id,password_hash,credential,allocation_subject,consent_version)
      VALUES($1,$2,$3,$4,$5,'')`, [email, account.id, await passwordHash(password), credential.seal(sk), 'compose-test:' + account.id]);
  });
  console.log('App user ready: ' + email + ' (password: .runtime/app-password)');
} finally {
  await db.close();
}
