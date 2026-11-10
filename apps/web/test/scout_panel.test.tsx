import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import ScoutPanel, { groupEntities } from '../components/ScoutPanel';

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

describe('groupEntities', () => {
  it('groups by type in profile order and drops empty types', () => {
    const groups = groupEntities([
      { type: 'location', name: 'Alexandria', attributes: {}, sourceUrl: 'u', confidence: 1 },
      { type: 'brand', name: 'Egytronic', attributes: {}, sourceUrl: 'u', confidence: 1 },
      { type: 'service', name: 'تركيب', attributes: {}, sourceUrl: 'u', confidence: 1 },
      { type: 'service', name: 'صيانة', attributes: {}, sourceUrl: 'u', confidence: 1 },
    ]);
    expect(groups.map((g) => g.type)).toEqual(['brand', 'service', 'location']);
    expect(groups.find((g) => g.type === 'service')!.items).toHaveLength(2);
  });
});
