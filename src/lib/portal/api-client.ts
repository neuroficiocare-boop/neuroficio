export class CareApiError extends Error {
  constructor(message: string, public status: number) { super(message); }
}
export function createPortalApi(fetcher: typeof fetch = fetch) {
  return async function api(path: string, body?: object) {
    let response: Response;
    try {
      response = await fetcher(`/api/portal/${path}`, {
        method: body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store',
        signal: AbortSignal.timeout(30000),
        headers: body ? { 'Content-Type': 'application/json' } : {}, ...(body ? { body: JSON.stringify(body) } : {}),
      });
    } catch { throw new CareApiError('The care service could not be reached. Check your connection and try again.', 503); }
    const result = await response.json().catch(() => null);
    if (!result || typeof result !== 'object') throw new CareApiError('The care service returned an unexpected response. Please try again.', 503);
    if (!response.ok) throw new CareApiError(result.error || 'The care service could not complete this request.', response.status);
    return result;
  };
}
