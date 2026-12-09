import { AppError } from '../../utils/errors.js';

/** JSON call to a payment provider with a timeout and friendly errors. */
export async function providerFetch(label, url, { method = 'GET', secretKey, body } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    throw new AppError(502, `Could not reach ${label}. Please try again.`, 'PAYMENT_PROVIDER_UNREACHABLE', { cause: err.message });
  }
  const payload = await res.json().catch(() => ({}));
  return { ok: res.ok, httpStatus: res.status, payload };
}

export function providerError(label, httpStatus, payload) {
  const msg = payload?.message || `${label} rejected the request`;
  const status = httpStatus === 401 ? 400 : httpStatus >= 500 ? 502 : 400;
  return new AppError(status, httpStatus === 401 ? `${label} rejected the secret key` : msg, 'PAYMENT_PROVIDER_ERROR');
}
