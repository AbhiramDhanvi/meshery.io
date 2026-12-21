'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Liquid } = require('liquidjs');
const { test } = require('node:test');

const { buildLeaderboard } = require('../.github/scripts/fetch-leaderboard.js');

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
  engine.registerFilter('jsonify', (val) => JSON.stringify(val));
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

function makeNode(tag = 'div') {
  const attrs = {};
  const listeners = {};
  const node = {
    tagName: tag.toUpperCase(),
    className: '',
    href: '',
    src: '',
    alt: '',
    value: '',
    style: {},
    children: [],
    _text: '',
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    get innerHTML() {
      throw new Error('innerHTML should not be used by leaderboard rendering');
    },
    set innerHTML(_v) {
      throw new Error('innerHTML should not be used by leaderboard rendering');
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    querySelector(sel) {
      const cls = sel.startsWith('.') ? sel.slice(1) : null;
      const walk = (n) => {
        for (const c of n.children) {
          if (cls && c.className.split(/\s+/).includes(cls)) return c;
          const found = walk(c);
          if (found) return found;
        }
        return null;
      };
      return walk(node);
    },
  };
  return node;
}

function collectByTag(rootNode, tag) {
  const out = [];
  const target = tag.toUpperCase();
  const walk = (n) => {
    for (const c of n.children) {
      if (c.tagName === target) out.push(c);
      walk(c);
    }
  };
  walk(rootNode);
  return out;
}

test('leaderboard escapes </script> in periods JSON and default_period', () => {
  const tpl = read('_includes', 'leaderboard.html');
  const periods = {
    weekly: [
      {
        rank: 1,
        username: 'alice</script><img src=x onerror=alert(1)>',
        profile_url: 'https://discuss.meshery.io/u/alice',
        avatar: '/user_avatar/a.png',
        score: 10,
      },
    ],
  };

  const html = liquid.parseAndRenderSync(tpl, {
    site: {
      data: {
        leaderboard: {
          last_updated: '2026-12-21T00:00:00Z',
          default_period: 'weekly</script><svg onload=alert(1)>',
          periods,
        },
      },
    },
  });

  const dataMatch = html.match(/<script type="application\/json" id="leaderboard-data">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch);
  assert.doesNotMatch(dataMatch[1], /<\/script>/i);
  assert.match(dataMatch[1], /<\\\/script>/i);
  assert.deepEqual(JSON.parse(dataMatch[1].trim()), periods);

  const defaultMatch = html.match(/var defaultPeriod = (.*);/);
  assert.ok(defaultMatch);
  assert.doesNotMatch(defaultMatch[1], /<\/script>/i);
  assert.equal(JSON.parse(defaultMatch[1]), 'weekly</script><svg onload=alert(1)>');
});

test('leaderboard escaping matches Jekyll 4.4.1 filter output', { skip: !hasJekyll }, () => {
  const tpl = read('_includes', 'leaderboard.html');
  const data = {
    last_updated: '2026-12-21T00:00:00Z',
    default_period: 'weekly</script>',
    periods: { weekly: [{ rank: 1, username: 'bob</script>', score: 5 }] },
  };
  const rubyProgram = `
    require "json"
    require "jekyll"

    payload = JSON.parse(STDIN.read)
    config = Jekyll.configuration("source" => payload["root"], "quiet" => true)
    site = Jekyll::Site.new(config)
    site.reset
    parsed = site.liquid_renderer.file("leaderboard.html").parse(payload["tpl"])
    out = parsed.render!(
      { "site" => { "data" => { "leaderboard" => payload["leaderboard"] } } },
      :registers => { :site => site },
      :strict_filters => true
    )
    print out
  `;
  const res = spawnSync('ruby', ['-e', rubyProgram], {
    cwd: root,
    env: rubyEnv,
    input: JSON.stringify({ root, tpl, leaderboard: data }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const dataMatch = res.stdout.match(/<script type="application\/json" id="leaderboard-data">([\s\S]*?)<\/script>/);
  assert.ok(dataMatch);
  assert.doesNotMatch(dataMatch[1], /<\/script>/i);
  assert.deepEqual(JSON.parse(dataMatch[1].trim()), data.periods);

  const defaultMatch = res.stdout.match(/var defaultPeriod = (.*);/);
  assert.ok(defaultMatch);
  assert.doesNotMatch(defaultMatch[1], /<\/script>/i);
  assert.equal(JSON.parse(defaultMatch[1]), data.default_period);
});

test('leaderboard script builds safe DOM, blocks unsafe URLs, coerces rank, and tolerates missing elements', () => {
  const tpl = read('_includes', 'leaderboard.html');
  const payload = {
    weekly: [
      {
        rank: 1,
        username: 'SafeUser',
        profile_url: 'javascript:alert(1)',
        avatar: 'data:text/html,<script>alert(1)</script>',
        posts: 2,
        likes: 3,
        solutions: 1,
        score: 11,
      },
      {
        rank: '2" onclick="alert(1)',
        username: 'InjectedRank',
        profile_url: 'https://discuss.meshery.io/u/injected',
        avatar: '/assets/images/ok.png',
        score: 9,
      },
      {
        rank: 4,
        username: '<img src=x onerror=alert(1)>',
        profile_url: 'https://discuss.meshery.io/u/alice',
        avatar: 'javascript:alert(2)',
        score: 4,
      },
    ],
  };

  const rendered = liquid.parseAndRenderSync(tpl, {
    site: {
      data: {
        leaderboard: {
          last_updated: '2026-12-21T00:00:00Z',
          default_period: 'weekly',
          periods: payload,
        },
      },
    },
  });

  const scripts = Array.from(rendered.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g));
  assert.equal(scripts.length, 3);

  const podium = makeNode('div');
  const tbody = makeNode('tbody');
  const emptyState = makeNode('p');
  const wrapper = makeNode('div');
  const periodSelect = makeNode('select');
  const filterInput = makeNode('input');
  const dataEl = makeNode('script');
  dataEl.textContent = scripts[0][1];

  const byId = {
    'leaderboard-data': dataEl,
    'leaderboard-podium': podium,
    'leaderboard-tbody': tbody,
    'leaderboard-empty-state': emptyState,
    'period-select': periodSelect,
    'leaderboard-filter': filterInput,
  };

  const doc = {
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => makeNode(tag),
    querySelector: (sel) => (sel === '.leaderboard-wrapper' ? wrapper : null),
    querySelectorAll: (sel) => {
      if (sel === '#leaderboard-table tbody tr') return tbody.children;
      if (sel === '.podium-card') return podium.children;
      return [];
    },
  };

  vm.runInNewContext(scripts[1][1], { document: doc, Date, Object });
  vm.runInNewContext(scripts[2][1], { document: doc, URL, Number, Array });

  // Crafted non-numeric rank is rejected from podium; safe user renders without javascript:/data: URLs
  assert.equal(podium.children.length, 1);
  assert.equal(collectByTag(podium, 'a').length, 0);
  const podiumImgs = collectByTag(podium, 'img');
  assert.equal(podiumImgs.length, 1);
  assert.equal(podiumImgs[0].src, '/assets/images/nav-icons/community.svg');

  // Table row escapes username as text, adds rel="noopener noreferrer", and replaces unsafe avatar URL
  assert.equal(tbody.children.length, 1);
  const tableLinks = collectByTag(tbody, 'a');
  assert.equal(tableLinks.length, 1);
  assert.equal(tableLinks[0].href, 'https://discuss.meshery.io/u/alice');
  assert.equal(tableLinks[0].getAttribute('rel'), 'noopener noreferrer');
  const tableImgs = collectByTag(tbody, 'img');
  assert.equal(tableImgs[0].src, '/assets/images/nav-icons/community.svg');
  assert.equal(tbody.querySelector('.leaderboard-username').textContent, '<img src=x onerror=alert(1)>');

  // Missing DOM nodes do not throw
  const emptyDoc = {
    getElementById: () => null,
    createElement: (tag) => makeNode(tag),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  vm.runInNewContext(scripts[1][1], { document: emptyDoc, Date, Object });
  vm.runInNewContext(scripts[2][1], { document: emptyDoc, URL, Number, Array });
});

test('fetch-leaderboard encodes usernames and rejects non-root-relative avatar templates', () => {
  const board = buildLeaderboard([
    {
      user: {
        username: 'user/name?x=1',
        avatar_template: '//evil.example/{size}.png',
      },
      post_count: 2,
      likes_received: 1,
      solutions: 0,
    },
    {
      user: {
        username: 'alice',
        avatar_template: 'https://evil.example/{size}.png',
      },
      post_count: 1,
      likes_received: 0,
      solutions: 0,
    },
    {
      user: {
        username: 'carol',
        avatar_template: '/user_avatar/a\\b/{size}.png',
      },
      post_count: 1,
      likes_received: 0,
      solutions: 0,
    },
    {
      user: {
        username: 'dave',
        avatar_template: '/user_avatar/a\nb/{size}.png',
      },
      post_count: 1,
      likes_received: 0,
      solutions: 0,
    },
    {
      user: {
        username: 'bob',
        avatar_template: '/user_avatar/discuss.meshery.io/bob/{size}/1.png',
      },
      post_count: 1,
      likes_received: 0,
      solutions: 0,
    },
  ]);

  const encoded = board.find((u) => u.username === 'user/name?x=1');
  assert.equal(encoded.profile_url, 'https://discuss.meshery.io/u/user%2Fname%3Fx%3D1');
  assert.equal(encoded.avatar, '');

  const alice = board.find((u) => u.username === 'alice');
  assert.equal(alice.avatar, '');

  assert.equal(board.find((u) => u.username === 'carol').avatar, '');
  assert.equal(board.find((u) => u.username === 'dave').avatar, '');

  const bob = board.find((u) => u.username === 'bob');
  assert.equal(bob.avatar, 'https://discuss.meshery.io/user_avatar/discuss.meshery.io/bob/200/1.png');
});
