import { PortalError } from './validation';

type AuthProblem = { code?: string; status?: number; name?: string };
export function authProblem(error: unknown): AuthProblem {
  return error && typeof error === 'object' ? error as AuthProblem : {};
}
export function temporaryAuthFailure(error: unknown) {
  const { code, status, name } = authProblem(error);
  return status === 0 || (status !== undefined && status >= 500) || name === 'AuthRetryableFetchError'
    || name === 'AbortError' || name === 'TimeoutError' || code === 'request_timeout' || code === 'conflict';
}
export function authError(error: unknown, fallback: string, status = 400): PortalError {
  const problem = authProblem(error);
  if (problem.status === 429 || problem.code?.startsWith('over_')) return new PortalError('Too many attempts or emails. Please wait a few minutes before trying again.', 429);
  if (temporaryAuthFailure(error)) return new PortalError('The sign-in service is temporarily unavailable. Your password has not been rejected. Please try again shortly.', 503);
  switch (problem.code) {
    case 'email_not_confirmed': return new PortalError('Verify your invitation email before signing in. If needed, request a new password setup link.', 403);
    case 'email_address_not_authorized': return new PortalError('Email delivery is not available for this address yet. Please contact the NeuroFicio care team.', 503);
    case 'email_provider_disabled': return new PortalError('Email sign-in is temporarily unavailable. Please contact the NeuroFicio care team.', 503);
    case 'weak_password': return new PortalError('Choose a stronger password of at least 12 characters. Avoid common or reused passwords.');
    case 'same_password': return new PortalError('This password is already set. Return to sign-in and use it, or choose a different password.');
    case 'reauthentication_needed': case 'reauthentication_not_valid': return new PortalError('Request a fresh password setup link before changing your password.', 403);
    default: return new PortalError(fallback, status);
  }
}
export function invalidSession(error: unknown) {
  const { code } = authProblem(error);
  return ['refresh_token_not_found', 'refresh_token_already_used', 'session_expired', 'session_not_found', 'user_not_found', 'user_banned', 'bad_jwt'].includes(code ?? '');
}
