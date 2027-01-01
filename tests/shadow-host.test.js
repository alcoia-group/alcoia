// @vitest-environment jsdom
import { describe, it, expect, afterEach } from 'vitest';
import { createShadowHost, shadowOf, removeAllShadowHosts } from '../alcoia/src/content/shadow-host.js';

describe('what Alcoia draws on a page', () => {
  afterEach(() => { removeAllShadowHosts(); globalThis.__ALCOIA_OPEN_SHADOW__ = true; });

  it("cannot be read by the page's own scripts, but can by ours", () => {
    delete globalThis.__ALCOIA_OPEN_SHADOW__;
    const { host, shadow } = createShadowHost('', 1);
    shadow.appendChild(document.createElement('p')).textContent = 'saved on another site';
    expect(document.querySelector('[data-alcoia-host]').shadowRoot).toBe(null);
    expect(shadowOf(host).textContent).toContain('saved on another site');
  });
});
