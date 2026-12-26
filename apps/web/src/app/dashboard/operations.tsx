import { API_BASE } from './data';

export async function save(token: string, path: string, body: unknown) {
  const response = await fetch(API_BASE + path, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.json().catch(() => null))?.message || 'Unable to save changes.');
}
