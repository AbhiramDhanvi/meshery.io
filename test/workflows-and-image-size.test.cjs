'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const yaml = require('js-yaml');

const root = path.join(__dirname, '..');
const read = (...parts) => fs.readFileSync(path.join(root, ...parts), 'utf8');

function buildRubyEnv() {
  const bundleBase = path.join(root, 'vendor', 'bundle', 'ruby');
  const vendorGems = fs.existsSync(bundleBase)
    ? fs.readdirSync(bundleBase).map((entry) => path.join(bundleBase, entry))
    : [];
  const gemPath = [...vendorGems, process.env.GEM_PATH].filter(Boolean).join(path.delimiter);
  return { ...process.env, GEM_PATH: gemPath };
}

const rubyEnv = buildRubyEnv();
const hasFastImage =
  spawnSync('ruby', ['-e', 'require "fastimage"; require "json"'], {
    cwd: root,
    env: rubyEnv,
    encoding: 'utf8',
  }).status === 0;

function pngHeader(width, height) {
  const header = Buffer.from('89504e470d0a1a0a0000000d4948445200000000000000000806000000', 'hex');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}

test('error-code-updater, label-commenter, and release-drafter pin actions, runners, and concurrency', () => {
  const workflows = [
    '.github/workflows/error-code-updater.yml',
    '.github/workflows/label-commenter.yml',
    '.github/workflows/release-drafter.yml',
  ];
  const pinnedRef = /@[0-9a-f]{40}$/;

  for (const wfPath of workflows) {
    const doc = yaml.load(read(wfPath));
    assert.ok(doc && doc.jobs, `${wfPath} should parse as valid YAML`);
    assert.ok(doc.concurrency && doc.concurrency.group, `${wfPath} should define concurrency.group`);
    assert.equal(doc.concurrency['cancel-in-progress'], false, `${wfPath} should not cancel in-progress runs`);

    for (const [jobName, job] of Object.entries(doc.jobs)) {
      assert.equal(job['runs-on'], 'ubuntu-24.04', `${wfPath} ${jobName} should run on ubuntu-24.04`);
      const steps = job.steps || [];
      assert.ok(
        steps.some((s) => typeof s.uses === 'string' && s.uses.startsWith('step-security/harden-runner@')),
        `${wfPath} ${jobName} should run step-security/harden-runner`
      );
      for (const step of steps) {
        if (step.uses) {
          assert.match(step.uses, pinnedRef, `${wfPath} ${jobName} uses unpinned action ${step.uses}`);
        }
      }
    }
  }

  const labelDoc = yaml.load(read('.github/workflows/label-commenter.yml'));
  const checkoutStep = labelDoc.jobs.comment.steps.find((s) => s.uses && s.uses.startsWith('actions/checkout@'));
  assert.equal(checkoutStep.with['persist-credentials'], false);
  const commenterStep = labelDoc.jobs.comment.steps.find(
    (s) => s.uses && s.uses.startsWith('peaceiris/actions-label-commenter@')
  );
  assert.equal(commenterStep.with.github_token, '${{ secrets.GITHUB_TOKEN }}');

  const errorRaw = read('.github/workflows/error-code-updater.yml');
  assert.doesNotMatch(errorRaw, /git pull origin master/);
  assert.match(errorRaw, /git pull --rebase --autostash origin master/);
  const errorDoc = yaml.load(errorRaw);
  assert.equal(errorDoc.concurrency.queue, 'max');
});

test('image_size.rb allows in-source images and rejects traversal, backslashes, control chars, and symlinks', { skip: !hasFastImage }, () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'meshery-imgsize-'));
  const siteSource = path.join(tmpBase, 'site');
  const outsideDir = path.join(tmpBase, 'outside');
  fs.mkdirSync(path.join(siteSource, 'assets'), { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });

  fs.writeFileSync(path.join(siteSource, 'assets', 'ok.png'), pngHeader(320, 180));
  const outsidePng = path.join(outsideDir, 'secret.png');
  fs.writeFileSync(outsidePng, pngHeader(999, 777));

  let hasSymlink = false;
  try {
    fs.symlinkSync(outsidePng, path.join(siteSource, 'assets', 'escape.png'));
    hasSymlink = true;
  } catch {
    // OS may disallow file symlinks without elevated privileges.
  }

  try {
    const rubyProgram = `
      require "json"

      payload = JSON.parse(STDIN.read)

      module Liquid
        class Template
          def self.register_filter(_mod); end
        end
      end

      $warnings = []
      module Jekyll
        module Logger
          def self.warn(prefix, msg)
            $warnings << "#{prefix} #{msg}"
          end
        end
        def self.logger
          Logger
        end
      end

      load File.join(payload["root"], "_plugins", "image_size.rb")

      Site = Struct.new(:source)
      Context = Struct.new(:registers)
      host = Object.new
      host.extend(ImageSizeFilter)
      host.instance_variable_set(:@context, Context.new({ site: Site.new(payload["site_source"]) }))

      results = payload["paths"].map { |p| host.image_size_attributes(p) }
      puts JSON.generate({ "results" => results, "warnings" => $warnings })
    `;

    const paths = [
      '/assets/ok.png',
      '/../outside/secret.png',
      '../../outside/secret.png',
      '/assets\\ok.png',
      '/assets/ok.png\n',
      'https://example.com/a.png',
      '//example.com/b.png',
      '/assets/missing.png',
    ];
    if (hasSymlink) paths.push('/assets/escape.png');

    const res = spawnSync('ruby', ['-e', rubyProgram], {
      cwd: root,
      env: rubyEnv,
      input: JSON.stringify({ root, site_source: siteSource, paths }),
      encoding: 'utf8',
    });
    assert.equal(res.status, 0, res.stderr || res.stdout);
    const data = JSON.parse(res.stdout);

    assert.equal(data.results[0], 'width="320" height="180"');
    for (let i = 1; i < data.results.length; i += 1) {
      assert.equal(data.results[i], '', `expected empty result for ${paths[i]}`);
    }
    assert.ok(data.warnings.some((w) => w.includes('resolves outside the site source')));
    assert.ok(data.warnings.some((w) => w.includes('invalid characters')));
    assert.ok(data.warnings.some((w) => w.includes('/assets/missing.png is not a file')));
    if (hasSymlink) {
      assert.ok(data.warnings.some((w) => w.includes('symlink outside the site source')));
    }
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
