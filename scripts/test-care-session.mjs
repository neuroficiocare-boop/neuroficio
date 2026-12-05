import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText;
const url = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`;
const validation = await import(url(compile(await readFile(new URL('../src/lib/portal/validation.ts', import.meta.url), 'utf8'))));
globalThis.__sessionDeps = validation;
const errors = await import(url(compile(await readFile(new URL('../src/lib/portal/auth-errors.ts', import.meta.url), 'utf8')).replace(/import \{([^}]+)\} from [^;]+;/g, (_, names) => `const {${names}} = globalThis.__sessionDeps;`)));
const jar = new Map(); const writes = [];
let sessionError, verifyError, revokeError, revoked, sessionCalls = 0;
const original = { access_token: 'old-access', refresh_token: 'old-refresh' };
let current = original;
const user = { id: 'user-a', email: 'member@example.test', email_confirmed_at: '2026-12-05' };
let role = 'lead'; let mfaCalls = 0;
const db = {
  from: () => ({ select: () => ({ maybeSingle: async () => ({ data: role ? { role, clinic_id: 'clinic-a' } : null, error: null }) }) }),
  rpc: async () => ({ data: false, error: null }),
  auth: {
    setSession: async () => { sessionCalls++; return { data: { session: sessionError ? null : current }, error: sessionError }; },
    getUser: async () => ({ data: { user: verifyError ? null : user }, error: verifyError }),
    admin: { signOut: async (token, scope) => { revoked = { token, scope }; if (revokeError) throw revokeError; return { error: null }; } },
    mfa: { getAuthenticatorAssuranceLevel: async () => { mfaCalls++; throw Error('Disabled MFA service must not be called'); } },
  },
};
globalThis.__sessionDeps = { ...validation, ...errors,
  cookies: async () => ({ get: key => jar.has(key) ? { value: jar.get(key) } : undefined,
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (key, value, options) => { writes.push({ key, value, options }); if (options.maxAge === 0) jar.delete(key); else jar.set(key, value); },
  }),
  createClient: () => db, portalConfigurationReady: () => true, verifierStorage: () => ({}),
};
let serverCode = compile(await readFile(new URL('../src/lib/portal/server.ts', import.meta.url), 'utf8'));
serverCode = serverCode.replace(/import 'server-only';/g, '').replace(/import \{([^}]+)\} from [^;]+;/g, (_, names) => `const {${names}} = globalThis.__sessionDeps;`);
const server = await import(url(serverCode));
function reset() { jar.clear(); writes.length = 0; jar.set('nf-access', original.access_token); jar.set('nf-refresh', original.refresh_token); sessionError = null; verifyError = null; revokeError = null; revoked = null; current = original; }

test('Session lifecycle preserves valid sessions and reliably signs out', async t => {
 await t.test('a temporary refresh failure preserves the browser session', async () => {
   reset(); sessionError = { status: 503 }; await assert.rejects(server.authenticated(), e => e.status === 503); assert.equal(jar.get('nf-refresh'), 'old-refresh'); assert.equal(writes.length, 0);
 });
 await t.test('temporary user verification failure preserves newly rotated credentials', async () => {
   reset(); current = { access_token: 'new-access', refresh_token: 'new-refresh' }; verifyError = { status: 0, name: 'AuthRetryableFetchError' };
   await assert.rejects(server.authenticated(), e => e.status === 503); assert.equal(jar.get('nf-refresh'), 'new-refresh'); assert.ok(writes.every(w => w.options.httpOnly && w.options.path === '/api/portal'));
 });
 await t.test('definitively revoked sessions clear all portal session and verifier cookies', async () => {
   reset(); jar.set('nf-password-setup', '1'); jar.set('nf-pkce-test-code-verifier','verifier'); jar.set('unrelated', 'keep'); sessionError = { code: 'refresh_token_not_found', status: 400 };
   await assert.rejects(server.authenticated(), e => e.status === 401); assert.deepEqual([...jar], [['unrelated','keep']]);
 });
 await t.test('successful session checks return verified identity without rewriting unchanged cookies', async () => {
   reset(); const result = await server.authenticated(); assert.equal(result.user.id, user.id); assert.equal(writes.length, 0);
 });
 await t.test('logout revokes only the local session and never refreshes it', async () => {
   reset(); const before = sessionCalls; await server.signOutSession(); assert.deepEqual(revoked, { token: 'old-access', scope: 'local' }); assert.equal(sessionCalls, before); assert.equal(jar.size, 0);
 });
 await t.test('logout clears local access even when upstream revocation fails', async () => {
   reset(); revokeError = new Error('provider down'); await server.signOutSession(); assert.equal(jar.size, 0);
 });
 await t.test('doctor and member identity checks do not depend on disabled MFA', async () => {
   reset(); mfaCalls = 0; role = 'lead'; assert.equal((await server.identity(db)).role, 'lead'); role = null; assert.equal((await server.identity(db)).role, 'patient'); assert.equal(mfaCalls, 0);
 });
 await t.test('password setup still blocks access to care records', async () => {
   reset(); await server.markPasswordSetup(true); await assert.rejects(server.identity(db), e => e.status === 403);
 });
});

const { loginFields } = await import(url(compile(await readFile(new URL('../src/lib/portal/auth-form.ts', import.meta.url), 'utf8'))));
const { createPortalApi, CareApiError } = await import(url(compile(await readFile(new URL('../src/lib/portal/api-client.ts', import.meta.url), 'utf8'))));
test('Autofilled fields override stale UI state without changing the password', () => {
 const fields = new FormData(); fields.set('email', '  MEMBER@Example.test  '); fields.set('password', '  exact password  ');
 assert.deepEqual(loginFields(fields, 'old-address@example.test'), { email: 'member@example.test', password: '  exact password  ' });
});
test('Portal requests include cookies and surface authentication failures', async () => {
 let options; const api = createPortalApi(async (_, init) => { options = init; return Response.json({ error: 'Email or password is incorrect.' }, { status: 401 }); });
 await assert.rejects(api('auth', { action: 'password-login' }), e => e instanceof CareApiError && e.status === 401);
 assert.equal(options.credentials, 'same-origin'); assert.equal(options.cache, 'no-store'); assert.ok(options.signal);
});
test('Network and non-JSON failures give a retryable service message', async () => {
 for (const fetcher of [async () => { throw new TypeError('fetch failed'); }, async () => new Response('<html>upstream unavailable</html>', { status: 502 })]) {
   await assert.rejects(createPortalApi(fetcher)('auth'), e => e.status === 503 && !e.message.includes('password'));
 }
});
