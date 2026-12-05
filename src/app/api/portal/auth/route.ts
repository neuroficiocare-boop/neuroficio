import { authenticated, checked, clearSession, client, emailMode, failure, json, markPasswordSetup, passwordSetupPending, pkceClient, saveSession, signOutSession } from '@/lib/portal/server';
import { authError, authProblem } from '@/lib/portal/auth-errors';
import { email, password, PortalError, sameOrigin, text, uuid } from '@/lib/portal/validation';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { db, user } = await authenticated();
    const membership = checked(await db.from('care_memberships').select('role').maybeSingle());
    const mfaRequired = Boolean(membership) && Boolean(checked(await db.rpc('care_staff_mfa_required')));
    let verified = false;
    let factors: { id: string; name?: string }[] = [];
    if (mfaRequired) {
      const { data: assurance, error: assuranceError } = await db.auth.mfa.getAuthenticatorAssuranceLevel();
      const { data: listed, error } = await db.auth.mfa.listFactors();
      if (assuranceError || error) throw authError(assuranceError ?? error, 'Staff verification could not be loaded. Try again.', 503);
      verified = assurance?.currentLevel === 'aal2';
      factors = listed?.totp.filter(f => f.status === 'verified').map(f => ({ id: f.id, name: f.friendly_name })) ?? [];
    }
    return json({ passwordSetup: await passwordSetupPending(), email: user.email, staff: Boolean(membership), mfaRequired, verified, factors });
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    sameOrigin(request);
    const raw = await request.text();
    if (raw.length > 12000) throw new PortalError('Request is too large.', 413);
    let body;
    try { body = JSON.parse(raw); } catch { throw new PortalError('The request could not be read. Please try again.'); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PortalError('Invalid request.');
    if (body.action === 'logout') {
      await signOutSession();
      return json({ ok: true });
    }
    if (body.action === 'password-login') {
      const db = client();
      const { data, error } = await db.auth.signInWithPassword({ email: email(body.email), password: password(body.password) });
      if (error) throw authError(error, 'Email or password is incorrect. If you have not saved a password yet, choose First visit or forgot your password.', 401);
      if (!data.session || !data.user?.email_confirmed_at) throw new PortalError('Verify your invitation email and finish password setup before signing in.', 403);
      await clearSession();
      await saveSession(data.session);
      return json({ ok: true });
    }
    if (body.action === 'request-password-reset') {
      const db = await pkceClient();
      const { error } = await db.auth.resetPasswordForEmail(email(body.email), { redirectTo: `${process.env.NEXT_PUBLIC_SITE_URL || 'https://www.neuroficio.com'}/portal` });
      if (error) {
        if (authProblem(error).status === 429 || authProblem(error).code?.startsWith('over_')) throw authError(error, 'Please wait before requesting another email.', 429);
        // Do not expose whether this care account exists. Log only a safe code,
        // never its email, tokens, password or the provider's raw message.
        const problem = authProblem(error);
        console.warn('Portal password setup delivery issue', { code: /^[a-z_]{1,60}$/.test(problem.code ?? '') ? problem.code : 'unknown', status: typeof problem.status === 'number' ? problem.status : 0 });
      }
      return json({ message: 'If this email has an active care account, check your inbox and spam folder for a password setup link. Open only the latest link in this same browser within 15 minutes. If nothing arrives, contact the care team. Requesting a link does not set your password.' });
    }
    if (body.action === 'send-code') {
      const address = email(body.email);
      const mode = emailMode();
      const db = mode === 'link' ? await pkceClient() : client();
      const { error } = await db.auth.signInWithOtp({ email: address, options: { shouldCreateUser: false, ...(mode === 'link' ? { emailRedirectTo: `${process.env.NEXT_PUBLIC_SITE_URL || 'https://www.neuroficio.com'}/portal` } : {}) } });
      // Do not disclose whether an email has a care account. Provider rate limits apply.
      if (error?.status === 429) throw authError(error, 'Please wait before requesting another email.', 429);
      return json({ message: mode === 'link' ? 'If this email has an active care account, a sign-in link will arrive shortly. Open it in this same browser within 15 minutes.' : 'If this email has an active care account, a sign-in code will arrive shortly.' });
    }
    if (body.action === 'exchange-link') {
      const db = await pkceClient();
      const code = text(body.code, 'Sign-in code', 2048);
      const flowId = typeof body.flow_id === 'string' && /^[a-f0-9]{16,64}$/.test(body.flow_id) ? body.flow_id : undefined;
      const { data, error } = await db.auth.exchangeCodeForSession(code, flowId ? { flowId } : undefined);
      if (error || !data.session) throw authError(error, 'This setup link is expired, already used or belongs to another browser. Request a new link and open only the latest email in the browser that requested it.');
      const { data: verified, error: verifyError } = await db.auth.getUser();
      if (verifyError || !verified.user?.email_confirmed_at) throw new PortalError('Email verification could not be confirmed. Please request a new link.');
      await saveSession(data.session);
      await markPasswordSetup(true);
      return json({ ok: true, passwordSetup: true, email: verified.user.email });
    }
    if (body.action === 'accept-invitation-link') {
      const expectedEmail = email(body.email);
      const newPassword = password(body.password, true);
      const db = client();
      const { data, error } = await db.auth.setSession({ access_token: text(body.access_token, 'Invitation', 6000), refresh_token: text(body.refresh_token, 'Invitation', 1000) });
      if (error || !data.session) throw authError(error, 'This invitation or recovery link has expired. Request a new password setup link.');
      const { data: verified, error: verifyError } = await db.auth.getUser();
      if (verifyError || !verified.user?.email_confirmed_at || verified.user.email?.toLowerCase() !== expectedEmail) throw new PortalError('The email address does not match this verified invitation.');
      const { error: passwordError } = await db.auth.updateUser({ password: newPassword });
      if (passwordError) throw authError(passwordError, 'Your password could not be saved. Try a different password or request a fresh setup link.');
      const { data: updated } = await db.auth.getSession();
      await saveSession(updated.session ?? data.session);
      await markPasswordSetup(false);
      return json({ ok: true, passwordSaved: true });
    }
    if (body.action === 'verify-code') {
      const token = text(body.code, 'Verification code', 10);
      if (!/^\d{6,10}$/.test(token)) throw new PortalError('Enter the numeric code from your email.');
      const { data, error } = await client().auth.verifyOtp({ email: email(body.email), token, type: body.invitation === true ? 'invite' : 'email' });
      if (error || !data.session) throw new PortalError('This code is invalid or has expired. Request another code.');
      await saveSession(data.session);
      return json({ ok: true });
    }
    const { db } = await authenticated();
    if (body.action === 'set-password') {
      const { error } = await db.auth.updateUser({ password: password(body.password, true) });
      if (error) throw authError(error, 'Your password could not be saved. Try a different password or request a fresh setup link.');
      const { data } = await db.auth.getSession();
      if (!data.session) throw new PortalError('Please request a fresh password setup link.', 401);
      await saveSession(data.session);
      await markPasswordSetup(false);
      return json({ ok: true, passwordSaved: true });
    }
    if (body.action === 'enroll-mfa') {
      const { data: factors } = await db.auth.mfa.listFactors();
      if (factors?.totp.some(f => f.status === 'verified')) throw new PortalError('Use your existing authenticator to verify your account.');
      for (const factor of factors?.all.filter(f => f.status === 'unverified') ?? []) await db.auth.mfa.unenroll({ factorId: factor.id });
      const { data, error } = await db.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'NeuroFicio Care' });
      if (error || !data) throw new PortalError('Authenticator setup failed. Please try again.');
      return json({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    }
    if (body.action === 'verify-mfa') {
      const factorId = uuid(body.factor_id);
      const code = text(body.code, 'Authenticator code', 6);
      if (!/^\d{6}$/.test(code)) throw new PortalError('Enter the six-digit authenticator code.');
      const { data, error } = await db.auth.mfa.challengeAndVerify({ factorId, code });
      if (error || !data) throw new PortalError('Authenticator code could not be verified. Try the current code.');
      const { data: session } = await db.auth.getSession();
      if (!session.session) throw new PortalError('Please sign in again.', 401);
      await saveSession(session.session);
      return json({ ok: true });
    }
    throw new PortalError('Unknown account action.');
  } catch (error) { return failure(error); }
}
