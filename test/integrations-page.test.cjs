'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'integrations', 'index.html'), 'utf8');
const dataJs = fs.readFileSync(path.join(root, 'integrations', 'data.js'), 'utf8');

function extractModuleScript() {
  const match = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  assert.ok(match, 'expected module script in integrations/index.html');
  return match[1];
}

function makeNode(tag = 'div') {
  const attrs = {};
  const listeners = {};
  const classes = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    id: '',
    src: '',
    alt: '',
    value: '',
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    _text: '',
    get className() {
      return [...classes].join(' ');
    },
    set className(v) {
      classes.clear();
      String(v || '')
        .split(/\s+/)
        .filter(Boolean)
        .forEach((c) => classes.add(c));
    },
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains: (name) => classes.has(name),
    },
    get textContent() {
      return this._text + this.children.map((c) => c.textContent).join('');
    },
    set textContent(v) {
      this._text = String(v ?? '');
      this.children = [];
    },
    get innerHTML() {
      throw new Error('innerHTML should not be used by integrations page script');
    },
    set innerHTML(_v) {
      throw new Error('innerHTML should not be used by integrations page script');
    },
    get childElementCount() {
      return this.children.length;
    },
    setAttribute(name, value) {
      attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    appendChild(child) {
      child.parentNode = node;
      this.children.push(child);
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    addEventListener(type, fn) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(fn);
    },
    dispatch(type, event) {
      (listeners[type] || []).forEach((fn) => fn(event));
    },
    closest(sel) {
      if (sel === '.element' && classes.has('element')) return node;
      return node.parentNode && typeof node.parentNode.closest === 'function'
        ? node.parentNode.closest(sel)
        : null;
    },
  };
  return node;
}

function makeThreeStubs(createdElements) {
  class Vec3 {
    constructor() {
      this.x = 0;
      this.y = 0;
      this.z = 0;
    }
    copy(other) {
      this.x = other.x;
      this.y = other.y;
      this.z = other.z;
      return this;
    }
    multiplyScalar(s) {
      this.x *= s;
      this.y *= s;
      this.z *= s;
      return this;
    }
  }
  class Object3D {
    constructor() {
      this.position = new Vec3();
      this.rotation = new Vec3();
      this.position.setFromSphericalCoords = () => {};
      this.position.setFromCylindricalCoords = () => {};
    }
    lookAt() {}
  }
  class CSS3DObject extends Object3D {
    constructor(el) {
      super();
      this.element = el;
      createdElements.push(el);
    }
  }
  class Tween {
    to() { return this; }
    easing() { return this; }
    onUpdate() { return this; }
    start() { return this; }
  }
  return {
    THREE: {
      PerspectiveCamera: class {
        constructor() {
          this.position = { z: 0 };
        }
        updateProjectionMatrix() {}
      },
      Scene: class {
        add() {}
      },
      Vector3: Vec3,
      Object3D,
    },
    TWEEN: {
      Tween,
      Easing: { Exponential: { InOut: 'ease' } },
      removeAll() {},
      update() { return false; },
    },
    TrackballControls: class {
      addEventListener() {}
      update() {}
      handleResize() {}
    },
    CSS3DRenderer: class {
      constructor() {
        this.domElement = makeNode('canvas');
      }
      setSize() {}
      render() {}
    },
    CSS3DObject,
  };
}

async function runIntegrationsScript(mockData, options = {}) {
  const createdElements = [];
  const windowListeners = {};
  const assignedUrls = [];

  const heading = makeNode('h1');
  const container = makeNode('div');
  const loader = makeNode('div');
  const menu = options.omitMenu ? null : makeNode('div');
  if (menu) menu.appendChild(makeNode('button'));
  const searchInput = options.omitSearch ? null : makeNode('input');
  const searchStatus = options.omitStatus ? null : makeNode('p');

  const byId = {
    container,
    menu,
    'integration-search': searchInput,
    'search-status': searchStatus,
  };

  const doc = {
    getElementById: (id) => byId[id] || null,
    querySelector: (sel) => {
      if (sel === '.loader') return loader;
      if (sel === '.integration-heading') return heading;
      return null;
    },
    createElement: (tag) => makeNode(tag),
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { assign: (u) => assignedUrls.push(u) },
    addEventListener: (type, fn) => {
      windowListeners[type] = windowListeners[type] || [];
      windowListeners[type].push(fn);
    },
    dispatch: (type, event) => {
      (windowListeners[type] || []).forEach((fn) => fn(event));
    },
  };

  const stubs = makeThreeStubs(createdElements);
  const raw = extractModuleScript();
  const runnable = raw
    .replace(/^\s*import[\s\S]*?from\s+["'][^"']+["'];\s*$/gm, '')
    .replace(
      /await\s+import\("[^"]+"\)/,
      'await Promise.resolve({ default: __mockData })'
    )
    .replace(/\binitApp\(\);/, 'return initApp();');

  await vm.runInNewContext(`(async () => {\n${runnable}\n})()`, {
    ...stubs,
    __mockData: mockData,
    document: doc,
    window: win,
    console: { error() {} },
    URL,
    Math,
    Set,
    Promise,
    requestAnimationFrame: () => {},
  });

  return { createdElements, heading, container, searchInput, searchStatus, assignedUrls, win };
}

test('integrations page removes innerHTML sinks, sets noopener on LIST, and styles focus-visible', () => {
  const script = extractModuleScript();
  assert.doesNotMatch(script, /\.innerHTML\b/);
  assert.match(
    html,
    /window\.open\('https:\/\/docs\.meshery\.io\/extensions\/integrations',\s*'_blank',\s*'noopener,noreferrer'\)/
  );
  assert.match(html, /\.element:focus-visible\s*\{/);
});

test('integrations script escapes text, blocks unsafe URLs, and supports keyboard tile activation', async () => {
  const mockData = [
    {
      name: '<img src=x onerror=alert(1)>',
      color: 'javascript:alert(1)',
      permalink: 'javascript:alert(2)',
    },
    {
      name: 'protocol-relative',
      color: '//evil.example/icon.svg',
      permalink: '//evil.example/docs',
    },
    {
      name: 'backslash-urls',
      color: '/assets\\evil.svg',
      permalink: '/\\evil.example',
    },
    {
      name: 'aws-lambda-controller',
      color: '/assets/images/integration/aws-lambda-controller/icons/color/aws-lambda-controller-color.svg',
      permalink: 'https://docs.meshery.io/extensibility/integrations/aws-lambda-controller',
    },
  ];

  const { createdElements, heading, container, assignedUrls, win } = await runIntegrationsScript(mockData);

  assert.equal(heading.textContent, '0+ Built-In Integrations');
  assert.equal(createdElements.length, 4);

  // Malicious entries get plain text, no img, and no link role/tab stop
  const [xssTile, protoTile, slashTile, safeTile] = createdElements;
  assert.equal(xssTile.children[0].children.length, 0);
  assert.equal(xssTile.children[1].textContent, '<img src=x onerror=alert(1)>');
  assert.equal(xssTile.getAttribute('role'), null);
  assert.equal(xssTile.getAttribute('tabindex'), null);
  assert.equal(protoTile.children[0].children.length, 0);
  assert.equal(protoTile.getAttribute('role'), null);
  assert.equal(slashTile.children[0].children.length, 0);
  assert.equal(slashTile.getAttribute('role'), null);

  // Safe tile has decorative img alt="" and full keyboard link semantics
  const safeImg = safeTile.children[0].children[0];
  assert.equal(safeImg.tagName, 'IMG');
  assert.equal(safeImg.alt, '');
  assert.equal(safeImg.getAttribute('draggable'), 'false');
  assert.equal(safeTile.getAttribute('role'), 'link');
  assert.equal(safeTile.getAttribute('tabindex'), '0');
  assert.equal(safeTile.getAttribute('aria-label'), 'View aws-lambda-controller integration');

  let prevented = 0;
  safeTile.dispatch('keydown', { key: 'Enter', preventDefault: () => { prevented++; } });
  safeTile.dispatch('keydown', { key: ' ', preventDefault: () => { prevented++; } });
  assert.equal(prevented, 2);
  assert.deepEqual(assignedUrls, [mockData[3].permalink, mockData[3].permalink]);

  // Pointer tap navigates; pointer drag past slop does not
  container.dispatch('pointerdown', { pointerId: 1, button: 0, clientX: 10, clientY: 10, target: safeTile });
  win.dispatch('pointerup', { pointerId: 1, button: 0, clientX: 12, clientY: 12 });
  assert.equal(assignedUrls.length, 3);

  container.dispatch('pointerdown', { pointerId: 2, button: 0, clientX: 10, clientY: 10, target: safeTile });
  win.dispatch('pointermove', { pointerId: 2, buttons: 1, clientX: 30, clientY: 10 });
  win.dispatch('pointerup', { pointerId: 2, button: 0, clientX: 30, clientY: 10 });
  assert.equal(assignedUrls.length, 3);
});

test('integrations script renders empty-data error safely and tolerates missing optional controls', async () => {
  const emptyRes = await runIntegrationsScript([]);
  assert.equal(emptyRes.container.children.length, 1);
  assert.equal(emptyRes.container.children[0].tagName, 'P');
  assert.match(emptyRes.container.children[0].textContent, /Could not load integrations/);

  const noControls = await runIntegrationsScript(
    [{ name: 'istio', color: '/assets/istio.svg', permalink: 'https://docs.meshery.io/extensibility/integrations/istio' }],
    { omitMenu: true, omitSearch: true, omitStatus: true }
  );
  assert.equal(noControls.createdElements.length, 1);
});

test('all live integrations/data.js entries pass getSafeUrl', () => {
  const script = extractModuleScript();
  const fnMatch = script.match(/function hasControlOrBackslash[\s\S]*?function openTileUrl/);
  assert.ok(fnMatch);
  const helperCode = fnMatch[0].replace(/function openTileUrl$/, '');
  const getSafeUrl = vm.runInNewContext(`${helperCode}\ngetSafeUrl;`, { URL });
  const liveSource = dataJs.replace(/\bexport\s+default\s+data\s*;?/, '');
  const liveData = vm.runInNewContext(`${liveSource}\ndata;`);
  assert.ok(Array.isArray(liveData) && liveData.length > 0);
  for (const item of liveData) {
    if (item.color) {
      assert.equal(getSafeUrl(item.color), item.color.trim(), `unsafe color for ${item.name}`);
    }
    if (item.permalink) {
      assert.equal(getSafeUrl(item.permalink), item.permalink.trim(), `unsafe permalink for ${item.name}`);
    }
  }
});
