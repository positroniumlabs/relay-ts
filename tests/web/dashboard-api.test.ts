import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, setUnauthorizedHandler } from '../../src/web/src/api/client.js';

afterEach(() => {
  vi.unstubAllGlobals();
  setUnauthorizedHandler(null);
});

describe('dashboard API', () => {
  it('shares unauthorized handling across domains and keeps login failures local', async () => {
    const unauthorized = vi.fn();
    setUnauthorizedHandler(unauthorized);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: { code: 'expired', message: 'Expired' } }, { status: 401 }),
      ),
    );
    await expect(api.auth.me()).rejects.toBeInstanceOf(ApiError);
    expect(unauthorized).not.toHaveBeenCalled();
    await expect(api.status.get()).rejects.toMatchObject({ code: 'expired', status: 401 });
    await expect(api.logs.exportDownload('log')).rejects.toMatchObject({ message: 'Expired' });
    expect(unauthorized).toHaveBeenCalledTimes(2);
  });

  it('sends JSON and multipart requests with browser credentials', async () => {
    const send = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ asset: { name: 'pause.png' } }),
    );
    vi.stubGlobal('fetch', send);
    await api.playback.enqueue('file:a.mp4', 'now');
    expect(send).toHaveBeenCalledWith(
      '/api/playback/enqueue',
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        body: JSON.stringify({ channel: 'file:a.mp4', mode: 'now' }),
      }),
    );
    const file = new File(['test'], 'pause.png');
    await expect(api.pause.upload(file)).resolves.toEqual({ name: file.name });
    const init = send.mock.calls[1]![1];
    expect(init.body).toBeInstanceOf(FormData);
    expect(new Headers(init.headers).has('content-type')).toBe(false);
  });

  it('preserves abort errors and the filename of binary exports', async () => {
    const abort = new DOMException('cancelled', 'AbortError');
    const send = vi
      .fn()
      .mockRejectedValueOnce(abort)
      .mockResolvedValueOnce(
        new Response('hello', {
          headers: { 'content-disposition': 'attachment; filename="server.log"' },
        }),
      );
    vi.stubGlobal('fetch', send);
    await expect(api.status.get()).rejects.toBe(abort);
    const result = await api.logs.exportDownload('log', { q: 'a & b', offset: 0 });
    expect(send.mock.calls[1]?.[0]).toBe('/api/logs/export?format=log&offset=0&q=a+%26+b');
    expect(result.filename).toBe('server.log');
    expect(await result.blob.text()).toBe('hello');
  });
});
