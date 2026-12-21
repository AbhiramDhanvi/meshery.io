'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const root = path.join(__dirname, '..');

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
const hasDeps =
  hasRuby &&
  spawnSync('ruby', ['-e', 'require "jekyll"; require "nokogiri"; require "reverse_markdown"; require "addressable/uri"; require "json"'], {
    cwd: root,
    env: rubyEnv,
    encoding: 'utf8',
  }).status === 0;

function runBuilder(payload) {
  const rubyProgram = `
    require "json"
    require "date"
    require "jekyll"

    payload = JSON.parse(STDIN.read)
    load File.join(payload["root"], "_plugins", "llms.rb")

    class FakePage < Jekyll::Page
      attr_accessor :url, :output, :output_ext, :data

      def initialize(spec)
        @url = spec["url"]
        @output = spec["output"] || ""
        @output_ext = spec["output_ext"] || ".html"
        @data = spec["data"] || {}
      end

      def write?
        true
      end

      def destination(_dest)
        "/nonexistent"
      end
    end

    FakeSite = Struct.new(:config, :pages, :collections, :dest)
    pages = payload["pages"].map { |p| FakePage.new(p) }
    site = FakeSite.new(payload["config"], pages, {}, payload["root"])
    builder = LlmsTxt::Builder.new(site)
    puts JSON.generate({
      "llms" => builder.llms,
      "llms_full" => builder.llms_full
    })
  `;
  const res = spawnSync('ruby', ['-e', rubyProgram], {
    cwd: root,
    env: rubyEnv,
    input: JSON.stringify({ root, ...payload }),
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  return JSON.parse(res.stdout);
}

test('llms.rb skips redirect stubs from front matter and meta refresh HTML', { skip: !hasDeps }, () => {
  const out = runBuilder({
    config: {
      title: 'Meshery',
      description: 'Cloud native manager',
      url: 'https://meshery.io',
      baseurl: '',
    },
    pages: [
      {
        url: '/',
        data: { title: 'Home' },
        output: '<html><body><main><p>Welcome home</p></main></body></html>',
      },
      {
        url: '/old-frontmatter/',
        data: { title: 'Old FM', redirect_to: '/new/' },
        output: '<html><body><main><p>Should skip frontmatter redirect</p></main></body></html>',
      },
      {
        url: '/old-layout/',
        data: { title: 'Old Layout', layout: 'redirect' },
        output: '<html><body><main><p>Should skip layout redirect</p></main></body></html>',
      },
      {
        url: '/old-meta/',
        data: { title: 'Old Meta' },
        output: '<html><head><meta HTTP-EQUIV="Refresh" content="0; url=/new/"></head><body><main><h1>Redirecting…</h1></main></body></html>',
      },
      {
        url: '/kept/',
        data: { title: 'Kept Page' },
        output: '<html><head><meta http-equiv="refresh" content="3600"></head><body><main><p>Real content</p></main></body></html>',
      },
    ],
  });

  assert.match(out.llms_full, /## Kept Page/);
  assert.match(out.llms_full, /Real content/);
  assert.doesNotMatch(out.llms_full, /Old FM/);
  assert.doesNotMatch(out.llms_full, /Old Layout/);
  assert.doesNotMatch(out.llms_full, /Old Meta/);
  assert.doesNotMatch(out.llms_full, /Redirecting/);
});

test('llms.rb strips unsafe URL schemes, keeps safe links, sanitizes headings, and drops hidden UI', { skip: !hasDeps }, () => {
  const out = runBuilder({
    config: {
      title: 'Meshery\n# Injected',
      description: 'Line one\n\n# Injected desc',
      url: 'https://meshery.io',
      baseurl: '',
    },
    pages: [
      {
        url: '/docs/page',
        data: { title: '# Heading Title\n## Second Line' },
        output: `<html><body><main>
          <p><a href="javascript:alert(1)">Bad JS</a></p>
          <p><a href="&#106;avascript:alert(2)">Encoded JS</a></p>
          <p><a href="java\tscript:alert(3)">Tab JS</a></p>
          <p><a href="vbscript:msgbox(1)">Bad VB</a></p>
          <p><a href="data:text/html,<script>alert(1)</script>">Bad Data</a></p>
          <p><a href="/assets\\bad">Backslash</a></p>
          <p><a href="relative/path">Rel</a></p>
          <p><a href="https://docs.meshery.io">Ext</a></p>
          <p><a href="mailto:hi@meshery.io">Mail</a></p>
          <p><a href="tel:+123456">Call</a></p>
          <div hidden>secret-hidden</div>
          <div aria-hidden="true">secret-aria</div>
          <div inert>secret-inert</div>
          <div role="dialog">secret-dialog</div>
        </main></body></html>`,
      },
    ],
  });

  // Title and description newlines are collapsed and leading # escaped
  assert.match(out.llms, /^# Meshery # Injected\n/);
  assert.match(out.llms, /^> Line one # Injected desc$/m);
  assert.match(out.llms_full, /## \\# Heading Title ## Second Line/);

  // Unsafe links keep visible text without unsafe href targets
  assert.match(out.llms_full, /Bad JS/);
  assert.match(out.llms_full, /Encoded JS/);
  assert.match(out.llms_full, /Tab JS/);
  assert.match(out.llms_full, /Bad VB/);
  assert.match(out.llms_full, /Bad Data/);
  assert.match(out.llms_full, /Backslash/);
  assert.doesNotMatch(out.llms_full, /javascript:/i);
  assert.doesNotMatch(out.llms_full, /vbscript:/i);
  assert.doesNotMatch(out.llms_full, /data:text\/html/i);
  assert.doesNotMatch(out.llms_full, /assets\\bad/);

  // Safe links remain intact and relative links are absolutized
  assert.match(out.llms_full, /\[Rel\]\(https:\/\/meshery\.io\/docs\/relative\/path\)/);
  assert.match(out.llms_full, /\[Ext\]\(https:\/\/docs\.meshery\.io\)/);
  assert.match(out.llms_full, /\[Mail\]\(mailto:hi@meshery\.io\)/);
  assert.match(out.llms_full, /\[Call\]\(tel:\+123456\)/);

  // Hidden, aria-hidden, inert, and dialog nodes are omitted
  assert.doesNotMatch(out.llms_full, /secret-hidden/);
  assert.doesNotMatch(out.llms_full, /secret-aria/);
  assert.doesNotMatch(out.llms_full, /secret-inert/);
  assert.doesNotMatch(out.llms_full, /secret-dialog/);
});
