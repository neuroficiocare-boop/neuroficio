import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const moduleUrl = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`;
const validation = await import(moduleUrl(compile(await readFile(new URL('../src/lib/portal/validation.ts', import.meta.url), 'utf8'))));
globalThis.__portalValidation = validation;
const authErrors = await import(moduleUrl(compile(await readFile(new URL('../src/lib/portal/auth-errors.ts', import.meta.url), 'utf8')).replace("import { PortalError } from './validation';", 'const { PortalError } = globalThis.__portalValidation;')));
let saved, pending, updated, signedIn, recoveryError, loginError, updateError;
let authenticatedError, logoutCalls = 0, authCalls = 0, isStaff = false, mfaCalls = 0;
const user = { email: 'member@example.test', email_confirmed_at: '2026-11-24', invited_at: '2026-11-24' };
const session = { access_token: 'test-access', refresh_token: 'test-refresh' };
const db = { from: () => ({ select: () => ({ maybeSingle: async () => ({ data: isStaff ? { role: 'lead' } : null, error: null }) }) }), rpc: async () => ({ data: false, error: null }), auth: {
  signInWithPassword: async input => { signedIn = input; return { data: { session, user }, error: loginError }; },
  resetPasswordForEmail: async () => ({ error: recoveryError }),
  exchangeCodeForSession: async () => ({ data: { session }, error: null }),
  getUser: async () => ({ data: { user }, error: null }),
  setSession: async () => ({ data: { session }, error: null }),
  updateUser: async input => { updated = input; return { error: updateError }; },
  getSession: async () => ({ data: { session } }),
  mfa: { getAuthenticatorAssuranceLevel: async () => { mfaCalls++; throw Error('MFA is not needed'); }, listFactors: async () => { mfaCalls++; throw Error('MFA is not needed'); } },
} };
globalThis.__portalAuthTest = { ...validation, ...authErrors,
  client: () => db, pkceClient: async () => db, emailMode: () => 'link', authenticated: async () => { authCalls++; if (authenticatedError) throw authenticatedError; return { db, user }; },
  signOutSession: async () => { logoutCalls++; saved = null; pending = false; },
  checked: r => r.data, clearSession: async () => { saved = null; pending = false; },
  saveSession: async value => { saved = value; }, markPasswordSetup: async value => { pending = value; }, passwordSetupPending: async () => pending,
  json: data => Response.json(data), failure: error => Response.json({ error: error.message }, { status: error.status || 500 }),
};
let code = compile(await readFile(new URL('../src/app/api/portal/auth/route.ts', import.meta.url), 'utf8'));
code = code.replace(/import \{([^}]+)\} from [^;]+;/g, (_, names) => `const {${names}} = globalThis.__portalAuthTest;`);
const { GET, POST } = await import(moduleUrl(code));
const post = body => POST(new Request('https://www.neuroficio.com/api/portal/auth', { method: 'POST', headers: { Origin: 'https://www.neuroficio.com' }, body: JSON.stringify(body) }));
test('Password authentication and verified setup', async t => {
 await t.test('passwords preserve spaces and enforce setup length', () => {
   assert.equal(validation.password('  a long password  ', true), '  a long password  ');
   for (const bad of ['short', ' '.repeat(12), 'x'.repeat(129), null]) assert.throws(() => validation.password(bad, true));
 });
 await t.test('invalid credentials never save a session and give a generic error', async () => {
   saved = null; loginError = { status: 400 }; const r = await post({ action: 'password-login', email: user.email, password: 'wrong' });
   assert.equal(r.status, 401); assert.equal(saved, null); assert.match((await r.json()).error, /Email or password is incorrect/); loginError = null;
 });
 await t.test('valid password login saves session without accepting a client-supplied role', async () => {
   pending = true; const r = await post({ action: 'password-login', email: user.email, password: '  valid password  ', role: 'lead' });
   assert.equal(r.status, 200); assert.equal(saved, session); assert.equal(pending, false);
   assert.deepEqual(signedIn, { email: user.email, password: '  valid password  ' });
 });
 await t.test('reset does not disclose account existence and honors rate limits', async () => {
   recoveryError = { status: 422, code: 'user_not_found' }; const r = await post({ action: 'request-password-reset', email: user.email });
   assert.equal(r.status, 200); assert.match((await r.json()).message, /^If this email/);
   recoveryError = { status: 429 }; assert.equal((await post({ action: 'request-password-reset', email: user.email })).status, 429); recoveryError = null;
 });
 await t.test('verified email link opens password setup before records', async () => {
   pending = false; const r = await post({ action: 'exchange-link', code: 'verified-link-code' });
   assert.equal(r.status, 200); assert.equal((await r.json()).passwordSetup, true); assert.equal(pending, true);
 });
 await t.test('failed password change preserves setup gate; success clears it', async () => {
   updateError = { message: 'unavailable' }; let r = await post({ action: 'set-password', password: 'a strong password' });
   assert.equal(r.status, 400); assert.equal(pending, true); updateError = null;
   r = await post({ action: 'set-password', password: 'a strong password' }); assert.equal(r.status, 200); assert.equal(pending, false); assert.deepEqual(updated, { password: 'a strong password' });
 });
 await t.test('invitation requires confirmed matching email before saving password', async () => {
   updated = null; let r = await post({ action: 'accept-invitation-link', email: 'other@example.test', password: 'a strong password', access_token: 'a', refresh_token: 'r' });
   assert.equal(r.status, 400); assert.equal(updated, null);
   r = await post({ action: 'accept-invitation-link', email: user.email, password: 'a strong password', access_token: 'a', refresh_token: 'r' }); assert.equal(r.status, 200); assert.deepEqual(updated, { password: 'a strong password' });
 });
 await t.test('provider outages do not claim a correct password was rejected', async () => {
   for (const error of [{ status: 503 }, { status: 0, name: 'AuthRetryableFetchError' }, { code: 'request_timeout' }]) {
     loginError = error; const r = await post({ action: 'password-login', email: user.email, password: 'valid password' });
     assert.equal(r.status, 503); assert.match((await r.json()).error, /temporarily unavailable/);
   }
   loginError = { status: 429 }; assert.equal((await post({ action: 'password-login', email: user.email, password: 'valid password' })).status, 429);
   loginError = { status: 400, code: 'email_not_confirmed' }; assert.equal((await post({ action: 'password-login', email: user.email, password: 'valid password' })).status, 403); loginError = null;
 });
 await t.test('reset responses protect account privacy without promising delivery', async () => {
   let message; for (const error of [null, { status: 422, code: 'user_not_found' }, { status: 400, code: 'email_address_not_authorized' }, { status: 503 }]) {
     recoveryError = error; const r = await post({ action: 'request-password-reset', email: user.email }); assert.equal(r.status, 200);
     const body = await r.json(); assert.match(body.message, /If nothing arrives, contact the care team/); assert.equal(body.message.includes('will arrive'), false); message ??= body.message; assert.equal(body.message, message);
   }
   recoveryError = null;
 });
 await t.test('doctors and members skip disabled authenticator services', async () => {
   mfaCalls = 0; for (const staff of [false, true]) { isStaff = staff; const r = await GET(); assert.equal(r.status, 200); const status = await r.json(); assert.equal(status.staff, staff); assert.equal(status.mfaRequired, false); }
   assert.equal(mfaCalls, 0);
 });
 await t.test('password updates give an explicit saved confirmation', async () => {
   const r = await post({ action: 'set-password', password: 'a strong password' }); assert.equal((await r.json()).passwordSaved, true);
   updateError = { code: 'same_password', status: 422 }; const same = await post({ action: 'set-password', password: 'a strong password' }); assert.equal(same.status, 400); assert.match((await same.json()).error, /already set/); updateError = null;
 });
 await t.test('verified recovery tokens do not require a historic invitation flag', async () => {
   const invited = user.invited_at; delete user.invited_at;
   const r = await post({ action: 'accept-invitation-link', email: user.email, password: 'a strong password', access_token: 'a', refresh_token: 'r' }); assert.equal(r.status, 200); user.invited_at = invited;
 });
 await t.test('logout does not load or refresh an expired account first', async () => {
   const calls = authCalls; authenticatedError = new Error('provider unavailable'); saved = session; pending = true;
   const r = await post({ action: 'logout' }); assert.equal(r.status, 200); assert.equal(saved, null); assert.equal(pending, false); assert.equal(authCalls, calls); assert.equal(logoutCalls, 1); authenticatedError = null;
 });
 await t.test('malformed auth payloads fail safely', async () => {
   for (const raw of ['null','[]','invalid-json']) { const r = await POST(new Request('https://www.neuroficio.com/api/portal/auth', { method: 'POST', headers: { Origin: 'https://www.neuroficio.com' }, body: raw })); assert.equal(r.status, 400); }
 });
 await t.test('cross-origin password requests are denied', async () => {
   const r = await POST(new Request('https://www.neuroficio.com/api/portal/auth', { method: 'POST', headers: { Origin: 'https://other.test' }, body: JSON.stringify({ action: 'password-login' }) })); assert.equal(r.status, 403);
 });
});
