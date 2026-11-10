import { describe, expect, it } from 'vitest';
import { scriptBodies, embeddedJson, inlineDataUris, candidateEndpoints, styleBlocks } from '../src/scout/scripts.js';
import { parsePage } from '../src/scout/dom.js';

describe('scriptBodies', () => {
  it('returns inline script text and skips src scripts', () => {
    const doc = parsePage('<script>var a=1</script><script src="/app.js"></script>');
    expect(scriptBodies(doc)).toEqual(['var a=1']);
  });
});

describe('embeddedJson', () => {
  it('reads __NEXT_DATA__', () => {
    const doc = parsePage('<script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"services":["a"]}}}</script>');
    const out = embeddedJson(doc) as any[];
    expect(out[0].props.pageProps.services).toEqual(['a']);
  });
  it('reads a window.__INITIAL_STATE__ assignment', () => {
    const doc = parsePage('<script>window.__INITIAL_STATE__ = {"products":[{"name":"x"}]};</script>');
    const out = embeddedJson(doc) as any[];
    expect(out.some((o) => o.products?.[0]?.name === 'x')).toBe(true);
  });
  it('reads a bare application/json script', () => {
    const doc = parsePage('<script type="application/json">{"a":1}</script>');
    expect(embeddedJson(doc)).toEqual([{ a: 1 }]);
  });
  it('ignores malformed embedded JSON instead of throwing', () => {
    expect(embeddedJson(parsePage('<script>window.__INITIAL_STATE__ = {oops</script>'))).toEqual([]);
  });
});

describe('inlineDataUris', () => {
  it('finds a base64 image in a script', () => {
    const found = inlineDataUris(['const LOGO = "data:image/png;base64,iVBORw0KGgo=";']);
    expect(found).toEqual(['data:image/png;base64,iVBORw0KGgo=']);
  });
});

describe('candidateEndpoints', () => {
  it('finds a firebase database url and a json path', () => {
    const doc = parsePage('<script>const c={databaseURL:"https://svc-default-rtdb.firebaseio.com"};fetch("/api/products.json")</script>');
    const eps = candidateEndpoints(doc, scriptBodies(doc));
    expect(eps.some((e) => e.includes('firebaseio.com'))).toBe(true);
    expect(eps.some((e) => e.includes('/api/products.json'))).toBe(true);
  });
});

describe('styleBlocks', () => {
  it('returns inline CSS', () => {
    expect(styleBlocks(parsePage('<style>:root{--a:#fff}</style>'))).toEqual([':root{--a:#fff}']);
  });
});
