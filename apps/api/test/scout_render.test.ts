import { describe, expect, it } from 'vitest';
import { renderWithBrowser } from '../src/scout/render.js';

/** A stand-in for the `BROWSER` binding; records the URL it was asked for. */
function stubBinding(response: Response | (() => Promise<Response>)) {
  const calls: string[] = [];
  const binding = {
    fetch: (input: string) => {
      calls.push(String(input));
      return typeof response === 'function' ? response() : Promise.resolve(response);
    },
  } as unknown as Fetcher;
  return { binding, calls };
}

describe('renderWithBrowser', () => {
  it('returns null when the binding is absent', () => {
    expect(renderWithBrowser(undefined, 1000)).toBeNull();
  });

  it('renders through the /content endpoint and reads the html field', async () => {
    const { binding, calls } = stubBinding(
      new Response(JSON.stringify({ html: '<html><body>مرحبا</body></html>' }), { status: 200 }),
    );
    const adapter = renderWithBrowser(binding, 5000);
    const html = await adapter!.render('https://a.example/pricing?x=1');
    expect(html).toContain('مرحبا');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toBe('https://browser-rendering/content?url=https%3A%2F%2Fa.example%2Fpricing%3Fx%3D1');
  });

  it('accepts the legacy `result` field', async () => {
    const { binding } = stubBinding(new Response(JSON.stringify({ result: '<html>ok</html>' }), { status: 200 }));
    expect(await renderWithBrowser(binding, 5000)!.render('https://a.example/')).toBe('<html>ok</html>');
  });

  it('throws on a non-ok response', async () => {
    const { binding } = stubBinding(new Response('nope', { status: 429 }));
    await expect(renderWithBrowser(binding, 5000)!.render('https://a.example/')).rejects.toThrow(/429/);
  });

  it('binds the binding as `this` (Workers rejects an unbound method call)', async () => {
    let sawThis: unknown = 'unset';
    const binding = {
      fetch(this: unknown) {
        sawThis = this;
        return Promise.resolve(new Response(JSON.stringify({ html: 'x' }), { status: 200 }));
      },
    } as unknown as Fetcher;
    await renderWithBrowser(binding, 5000)!.render('https://a.example/');
    expect(sawThis).toBe(binding);
  });
});
