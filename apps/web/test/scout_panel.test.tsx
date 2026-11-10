import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import ScoutPanel from '../components/ScoutPanel';

const render = () => renderToStaticMarkup(createElement(ScoutPanel));

describe('ScoutPanel', () => {
  it('renders a seed URL input and the crawl action', () => {
    const html = render();
    expect(html).toContain('افحص موقعك');
    expect(html).toContain('placeholder="https://example.com"');
    expect(html).toContain('ابدأ الفحص');
  });

  it('explains that discovered prices wait for human approval', () => {
    const html = render();
    expect(html).toContain('غير مفعّلة');
    expect(html).toContain('robots.txt');
  });
});
