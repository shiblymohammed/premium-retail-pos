'use client';
import { useEffect, useState } from 'react';
import { getStoredSession } from '@/lib/auth';
const url =
  (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').replace(/\/+$/, '') + '/workspace-brand';

export function useBrand() {
  const [name, set] = useState('Premium Retail');
  useEffect(() => {
    const controller = new AbortController();
    const update = (value: string) => {
      if (value) {
        set(value);
        document.title = value + ' POS';
      }
    };
    const change = (e: Event) => {
      controller.abort();
      update((e as CustomEvent<string>).detail);
    };
    window.addEventListener('workspace-brand', change);
    fetch(url, { signal: controller.signal, cache: 'no-store' })
      .then((r) => r.json())
      .then((r) => {
        if (!controller.signal.aborted) update(r.data?.name);
      })
      .catch(() => {});
    return () => {
      controller.abort();
      window.removeEventListener('workspace-brand', change);
    };
  }, []);
  return name;
}

export function Branding() {
  const current = useBrand();
  const [draft, set] = useState<string>();
  const [busy, lock] = useState(false);
  const [notice, say] = useState('');
  const value = draft ?? current;
  return (
    <form
      className="drawer-fields drawer-fields--opening"
      style={{ marginBottom: 18 }}
      onSubmit={async (e) => {
        e.preventDefault();
        lock(true);
        say('');
        try {
          const response = await fetch(url, {
            method: 'PATCH',
            headers: {
              Authorization: 'Bearer ' + getStoredSession()?.accessToken,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ name: value.trim() }),
          });
          const result = await response.json();
          if (!response.ok || !result.data?.name) throw Error();
          window.dispatchEvent(new CustomEvent('workspace-brand', { detail: result.data.name }));
          set(undefined);
          say('Display name saved.');
        } catch {
          say('Unable to save the display name. Please try again.');
        } finally {
          lock(false);
        }
      }}
    >
      <label>
        POS display name
        <input
          required
          maxLength={48}
          disabled={busy}
          value={value}
          onChange={(e) => {
            set(e.target.value);
            say('');
          }}
        />
      </label>
      <small>
        Shown to everyone on sign-in, in the sidebar and on the browser tab. Your billing name stays the same.
      </small>
      <div>
        <button className="admin-primary" disabled={busy || !value.trim() || value.trim() === current}>
          Save display name
        </button>{' '}
        <span role="status">{notice}</span>
      </div>
    </form>
  );
}
