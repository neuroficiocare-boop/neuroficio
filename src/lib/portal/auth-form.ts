/** Read DOM values, including browser/password-manager autofill, at submission. */
export function loginFields(fields: FormData, fallbackEmail = '') {
  const address = String(fields.get('email') ?? fallbackEmail).trim().toLowerCase();
  const password = fields.get('password');
  return { email: address, password: typeof password === 'string' ? password : '' };
}
