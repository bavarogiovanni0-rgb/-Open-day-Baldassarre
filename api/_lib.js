import { get, put } from '@vercel/blob';
import crypto from 'node:crypto';

export const SITE_URL = (process.env.SITE_URL || 'https://opendaybaldassarre.vercel.app').replace(/\/$/, '');
export const REDIRECT_URI = process.env.CANVA_REDIRECT_URI || SITE_URL + '/api/canva-callback';
const PRIVATE = { access: 'private' };

export function json(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && crypto.timingSafeEqual(aa, bb);
}

export async function readJson(pathname) {
  try {
    const result = await get(pathname, { ...PRIVATE, useCache: false });
    if (!result || result.statusCode !== 200 || !result.stream) return null;
    return JSON.parse(await new Response(result.stream).text());
  } catch (error) {
    if (String(error).includes('not found') || String(error).includes('404')) return null;
    throw error;
  }
}

export async function writeJson(pathname, value) {
  await put(pathname, JSON.stringify(value), {
    ...PRIVATE,
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: 'application/json; charset=utf-8',
    cacheControlMaxAge: 0,
  });
}

export async function readPrivateFile(pathname) {
  return get(pathname, { ...PRIVATE, useCache: false });
}

export function normalizeName(value) {
  return String(value || '').trim().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('it')
    .replace(/[’']/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
}

export async function getCanvaToken() {
  const saved = await readJson('private/config/canva-token.json');
  if (!saved?.access_token) throw new Error('Canva non è ancora collegato. Apri /admin.html e collega Canva.');

  // Canva may return an authorization-code token without a refresh token.
  // Use the access token while it is valid; refresh only when a refresh token exists.
  if (saved.expires_at && Date.now() < saved.expires_at - 60000) return saved.access_token;
  if (!saved.refresh_token) {
    throw new Error('La sessione Canva è scaduta. Riapri /admin.html e collega di nuovo Canva.');
  }

  const id = process.env.CANVA_CLIENT_ID;
  const secret = process.env.CANVA_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Mancano CANVA_CLIENT_ID o CANVA_CLIENT_SECRET su Vercel.');

  const basic = Buffer.from(id + ':' + secret).toString('base64');
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: saved.refresh_token });
  const response = await fetch('https://api.canva.com/rest/v1/oauth/token', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + basic, 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error('Rinnovo autorizzazione Canva non riuscito: ' + (data.error_description || data.error || response.status));
  const next = {
    access_token: data.access_token,
    refresh_token: data.refresh_token || saved.refresh_token,
    expires_at: Date.now() + Number(data.expires_in || 14400) * 1000,
    token_type: data.token_type || 'Bearer',
  };
  await writeJson('private/config/canva-token.json', next);
  return next.access_token;
}

export async function canvaFetch(path, token, options = {}) {
  const response = await fetch('https://api.canva.com/rest/v1' + path, {
    ...options,
    headers: { Authorization: 'Bearer ' + token, ...(options.headers || {}) },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Canva API ' + response.status + ': ' + (data.message || data.error || JSON.stringify(data)));
  return data;
}

export function isStudentTitle(title) {
  const words = String(title || '').trim().split(/\s+/);
  return words.length >= 2 && words.length <= 3 &&
    words.every(word => /^[\p{L}][\p{L}'’.-]*$/u.test(word));
}
