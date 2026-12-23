'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Liquid } = require('liquidjs');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const includesDir = path.join(root, '_includes');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function createLiquid() {
  const engine = new Liquid({
    root: includesDir,
    extname: '.html',
    strictFilters: true,
    jekyllInclude: true,
  });
  engine.registerFilter('relative_url', (val) => String(val || ''));
  return engine;
}

const liquid = createLiquid();

function buildRubyEnv() {
  const bundleBase = path.join(root, 'vendor', 'bundle', 'ruby');
  const vendorGems = fs.existsSync(bundleBase)
    ? fs.readdirSync(bundleBase).map((entry) => path.join(bundleBase, entry))
    : [];
  const gemPath = [...vendorGems, process.env.GEM_PATH].filter(Boolean).join(path.delimiter);
  return { ...process.env, GEM_PATH: gemPath };
}

const rubyEnv = buildRubyEnv();
const hasRuby = spawnSync('ruby', ['-v'], { encoding: 'utf8' }).status === 0;
const hasJekyll =
  hasRuby &&
  spawnSync('ruby', ['-e', 'require "jekyll"; require "json"'], {
    cwd: root,
    env: rubyEnv,
    encoding: 'utf8',
  }).status === 0;

function makePopupNode(tag) {
  const attrs = {};
  const listeners = {};
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    href: '',
    target: '',
    rel: '',
    type: '',
    textContent: '',
    children: [],
    removed: false,
    classList: {
      add: (n) => classes.add(n),
      contains: (n) => classes.has(n),
    },
    get innerHTML() {
      throw new Error('innerHTML should not be used in community-popup.js');
    },
    set innerHTML(_v) {
      throw new Error('innerHTML should not be used in community-popup.js');
    },
    setAttribute(name, value) { attrs[name] = String(value); },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null; },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    dispatch(type, event = {}) {
      (listeners[type] || []).forEach((fn) => fn(event));
    },
    contains(target) {
      if (target === node) return true;
      return this.children.some((c) => typeof c.contains === 'function' && c.contains(target));
    },
    remove() {
      this.removed = true;
    },
  };
  return node;
}

test('newcomers-map fixes aria-current, aria-label, Repository Overview link, and rel attributes', () => {
  const tpl = read('_includes', 'newcomers-map.html');

  const newcomersHtml = liquid.parseAndRenderSync(tpl, { page: { url: '/community/newcomers/' } });
  assert.doesNotMatch(newcomersHtml, /aria-current="page"/);
  assert.doesNotMatch(newcomersHtml, /aria-label="community handbook"/);
  assert.match(newcomersHtml, /aria-label="community guide"/);
  assert.match(newcomersHtml, /href="https:\/\/github\.com\/meshery"/);
  assert.doesNotMatch(newcomersHtml, /href="https:\/\/meshery\.io\/community"/);

  const relValues = newcomersHtml.match(/rel="[^"]*"/g) || [];
  assert.ok(relValues.length >= 3);
  for (const rel of relValues) {
    assert.equal(rel, 'rel="noopener noreferrer"');
  }

  const calendarHtml = liquid.parseAndRenderSync(tpl, { page: { url: '/calendar/' } });
  assert.match(calendarHtml, /aria-current="page"/);
});

test('tutorials-table escapes text, blocks unsafe URLs, separates presenters, and sets scope="col"', { skip: !hasJekyll }, () => {
  const tpl = read('_includes', 'tutorials-table.html');
  const recentDate = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const oldDate = '2024-01-15';
  const tutorials = [
    {
      date: recentDate,
      topic: 'Recent <script>alert(1)</script>',
      resources: {
        slides: 'javascript:alert(2)',
        recording: 'https://youtu.be/safe123',
      },
      presenters: [{ name: 'Alice' }, { name: '<b>Bob</b>' }],
    },
    {
      date: oldDate,
      topic: 'Older Tutorial',
      resources: { slides: 'https://docs.google.com/presentation/d/1' },
      presenters: [{ name: 'Carol' }],
    },
  ];

  const html = liquid.parseAndRenderSync(tpl, {
    site: { baseurl: '', data: { tutorials } },
  });

  assert.equal((html.match(/<th scope="col"/g) || []).length, 4);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /javascript:alert\(2\)/);
  assert.doesNotMatch(html, /<b>Bob<\/b>/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /<span>Alice<\/span>,\s*<span>&lt;b&gt;Bob&lt;\/b&gt;<\/span>/);
  assert.match(html, /href="https:\/\/youtu\.be\/safe123" target="_blank" rel="noopener noreferrer"/);
  assert.equal((html.match(/alt="New"/g) || []).length, 1);

  const rubyProgram = `
    require "json"
    require "jekyll"

    payload = JSON.parse(STDIN.read)
    config = Jekyll.configuration("source" => payload["root"], "quiet" => true)
    site = Jekyll::Site.new(config)
    site.reset
    parsed = site.liquid_renderer.file("tutorials-table.html").parse(payload["tpl"])
    out = parsed.render!(
      { "site" => { "baseurl" => "", "data" => { "tutorials" => payload["tutorials"] } } },
      :registers => { :site => site },
      :strict_filters => true
    )
    print out
  `;
  const res = spawnSync('ruby', ['-e', rubyProgram], {
    cwd: root,
    env: rubyEnv,
    input: JSON.stringify({ root, tpl, tutorials }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  assert.doesNotMatch(res.stdout, /javascript:alert\(2\)/);
  assert.match(res.stdout, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('community-popup.js uses safe DOM APIs, dialog ARIA, Escape close, and persists dismissal', () => {
  const code = read('js', 'community-popup.js');

  function runWithStorage(storage) {
    const appended = [];
    const docListeners = {};
    const prevBtn = { focused: false, focus() { this.focused = true; } };
    const doc = {
      readyState: 'complete',
      activeElement: prevBtn,
      body: { appendChild: (el) => appended.push(el) },
      createElement: (tag) => makePopupNode(tag),
      createElementNS: (_ns, tag) => makePopupNode(tag),
      addEventListener: (type, fn) => {
        docListeners[type] = docListeners[type] || [];
        docListeners[type].push(fn);
      },
      removeEventListener: (type, fn) => {
        if (docListeners[type]) {
          docListeners[type] = docListeners[type].filter((f) => f !== fn);
        }
      },
      dispatch: (type, event = {}) => {
        (docListeners[type] || []).forEach((fn) => fn(event));
      },
    };
    vm.runInNewContext(code, {
      document: doc,
      localStorage: storage,
      requestAnimationFrame: (fn) => fn(),
    });
    return { appended, doc, prevBtn };
  }

  const store = new Map();
  const mockStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const first = runWithStorage(mockStorage);
  assert.equal(first.appended.length, 1);
  const popupEl = first.appended[0];
  assert.equal(popupEl.getAttribute('role'), 'dialog');
  assert.equal(popupEl.getAttribute('aria-modal'), 'false');
  assert.equal(popupEl.getAttribute('aria-labelledby'), 'community-popup-heading');
  assert.equal(popupEl.classList.contains('visible'), true);

  // Move focus inside popup and dismiss via Escape
  const closeBtn = popupEl.children[0].children[0];
  assert.equal(closeBtn.type, 'button');
  first.doc.activeElement = closeBtn;
  first.doc.dispatch('keydown', { key: 'Escape', preventDefault: () => {} });
  assert.equal(popupEl.removed, true);
  assert.equal(first.prevBtn.focused, true);

  // Re-initializing skips showing because dismissal is persisted
  const second = runWithStorage(mockStorage);
  assert.equal(second.appended.length, 0);

  // Throwing storage degrades gracefully
  const broken = runWithStorage({
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  });
  assert.equal(broken.appended.length, 1);
});

test('community.html removes duplicate logo IDs, invalid border CSS, and relative asset paths', () => {
  const raw = read('collections', '_pages', 'community.html');
  assert.doesNotMatch(raw, /id="logo-dark-light"/);
  assert.equal((raw.match(/class="logo-dark-light"/g) || []).length, 5);
  assert.doesNotMatch(raw, /border:\s*px black/);
  const activeHtml = raw.replace(/<!--[\s\S]*?-->/g, '');
  assert.doesNotMatch(activeHtml, /\.\.\/\.\.\/assets\//);
});
