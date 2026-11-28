import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('the theme follows the system until toggled and restores a saved choice', () => {
  const script = readFileSync(new URL('./theme.js', import.meta.url), 'utf8');
  const storage = new Map();
  function mount() {
    const root = { dataset: {} };
    const events = {};
    const button = {
      setAttribute(name, value) { this[name] = value; },
      addEventListener(name, callback) { events[name] = callback; },
    };
    const system = {
      matches: true,
      addEventListener(name, callback) { events[name] = callback; },
    };
    runInNewContext(script, {
      document: {
        documentElement: root,
        getElementById: () => button,
        addEventListener(name, callback) { events[name] = callback; },
      },
      window: {
        matchMedia: () => system,
        localStorage: {
          getItem: (key) => storage.get(key),
          setItem: (key, value) => storage.set(key, value),
        },
      },
    });
    events.DOMContentLoaded();
    return { root, button, system, events };
  }
  const { root, button, system, events } = mount();
  assert.equal(root.dataset.theme, 'dark');
  system.matches = false;
  events.change();
  assert.equal(button['aria-pressed'], 'false');
  system.matches = true;
  events.change();
  events.click();
  assert.equal(root.dataset.theme, 'light');
  assert.equal(mount().root.dataset.theme, 'light');
});
