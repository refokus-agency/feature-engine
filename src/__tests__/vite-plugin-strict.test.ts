// @vitest-environment node
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build } from 'vite';
import { featureMetadataPlugin } from '../vite/index.ts';
import type { FeatureMetadataPluginOptions } from '../vite/index.ts';

const TMP_ROOT = resolve(tmpdir(), `vite-plugin-strict-test-${process.pid}`);
const KEPT_FILE = 'a.feature.js';
const DROPPED_FILE = 'b.feature.js';

function featureFile(props: string): string {
  return `import { defineFeature } from '@refokus-agency/feature-engine';\nexport default defineFeature({\n${props}\n});\n`;
}

const KEPT_FEATURE = featureFile(
  `id: "kept", selectors: ["[data-kept]"], priority: 1, onSetup() {}`,
);

const DUPLICATE_FEATURE = featureFile(
  `id: "kept", selectors: [], priority: 2, onSetup() {}`,
);

type DroppedFeatureCase = [name: string, droppedSource: string, reason: string];

const DROPPED_FEATURE_CASES: DroppedFeatureCase[] = [
  ['a file that does not parse', 'export default {{{', 'Failed to parse'],
  [
    'no default-exported defineFeature() call',
    'export default { id: "plain" };\n',
    'No valid defineFeature() call',
  ],
  [
    'a non-literal id',
    featureFile(`id: ID, selectors: [], priority: 1, onSetup() {}`),
    'Non-literal value for "id"',
  ],
  [
    'a non-literal timeout',
    featureFile(
      `id: "x", selectors: [], priority: 1, timeout: TIMEOUT, onSetup() {}`,
    ),
    'Non-literal value for "timeout"',
  ],
  [
    'a non-string id',
    featureFile(`id: 7, selectors: [], priority: 1, onSetup() {}`),
    '"id" must be a string literal',
  ],
  [
    'a non-numeric priority',
    featureFile(`id: "x", selectors: [], priority: "high", onSetup() {}`),
    '"priority" must be a numeric literal',
  ],
  [
    'a non-boolean global',
    featureFile(
      `id: "x", selectors: [], priority: 1, global: "yes", onSetup() {}`,
    ),
    '"global" must be a boolean literal',
  ],
  [
    'a non-positive timeout',
    featureFile(
      `id: "x", selectors: [], priority: 1, timeout: 0, onSetup() {}`,
    ),
    '"timeout" must be a positive number',
  ],
  [
    'a non-boolean enabled',
    featureFile(
      `id: "x", selectors: [], priority: 1, enabled: 1, onSetup() {}`,
    ),
    '"enabled" must be a boolean literal',
  ],
  [
    'a non-array selectors',
    featureFile(`id: "x", selectors: "[data-x]", priority: 1, onSetup() {}`),
    '"selectors" must be an array of string literals',
  ],
  [
    'a non-array dependencies',
    featureFile(
      `id: "x", selectors: [], priority: 1, dependencies: "a", onSetup() {}`,
    ),
    '"dependencies" must be an array of string literals',
  ],
  [
    'a spread element providing metadata',
    featureFile(`...shared, id: "x", selectors: [], priority: 1, onSetup() {}`),
    'Spread element in defineFeature()',
  ],
  [
    'a spread element providing the hook',
    featureFile(`id: "x", selectors: [], priority: 1, ...hooks`),
    'Spread element in defineFeature()',
  ],
  [
    'a computed key',
    featureFile(`[KEY]: 1, id: "x", selectors: [], priority: 1, onSetup() {}`),
    'Computed key in defineFeature()',
  ],
  [
    'a missing required field',
    featureFile(`id: "x", selectors: [], onSetup() {}`),
    'Missing required field "priority"',
  ],
  [
    'no onSetup or onEach hook',
    featureFile(`id: "x", selectors: [], priority: 1`),
    'No onSetup or onEach found',
  ],
  ['a duplicate feature id', DUPLICATE_FEATURE, 'Duplicate feature ID "kept"'],
];

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function setupProject(name: string, droppedSource?: string): string {
  const root = resolve(TMP_ROOT, name);
  const featuresDir = resolve(root, 'src', 'features');
  mkdirSync(featuresDir, { recursive: true });
  writeFileSync(
    resolve(root, 'src', 'main.js'),
    "import features from 'virtual:feature-metadata';\nexport default features.map((f) => f.id);\n",
    'utf-8',
  );
  writeFileSync(resolve(featuresDir, KEPT_FILE), KEPT_FEATURE, 'utf-8');
  if (droppedSource !== undefined) {
    writeFileSync(resolve(featuresDir, DROPPED_FILE), droppedSource, 'utf-8');
  }
  return root;
}

function buildProject(root: string, options?: FeatureMetadataPluginOptions) {
  return build({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [featureMetadataPlugin(options)],
    build: {
      write: false,
      lib: { entry: resolve(root, 'src', 'main.js'), formats: ['es'] },
      rollupOptions: { external: [/^@refokus-agency\//] },
    },
  });
}

async function expectBuildFailure(root: string, reason: string) {
  const failure = buildProject(root);
  await expect(failure).rejects.toThrow(reason);
  await expect(failure).rejects.toThrow(DROPPED_FILE);
}

async function expectDroppedWithWarning(root: string, reason: string) {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const output = JSON.stringify(await buildProject(root, { strict: false }));
  expect(output).toContain('id: \\"kept\\"');
  expect(output).not.toContain(DROPPED_FILE.replace('.js', ''));
  expect(warnSpy).toHaveBeenCalledWith(
    expect.stringMatching(
      new RegExp(`${escapeRegExp(reason)}.*${escapeRegExp(DROPPED_FILE)}`),
    ),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe('featureMetadataPlugin strict mode', () => {
  it.each(DROPPED_FEATURE_CASES)(
    '%s fails the build by default and is dropped with a warning under strict: false',
    async (name, droppedSource, reason) => {
      const root = setupProject(name.replace(/\W+/g, '-'), droppedSource);
      await expectBuildFailure(root, reason);
      await expectDroppedWithWarning(root, reason);
    },
  );

  it('names the file that already holds a duplicate id', async () => {
    const root = setupProject('duplicate-names-both', DUPLICATE_FEATURE);
    await expect(buildProject(root)).rejects.toThrow(
      new RegExp(`already used by \\S+/${escapeRegExp(KEPT_FILE)}\\)`),
    );
  });

  it('builds a feature whose timeout and global are null', async () => {
    const root = setupProject(
      'null-timeout',
      featureFile(
        `id: "nullable", selectors: [], priority: 1, timeout: null, global: null, onSetup() {}`,
      ),
    );
    const output = JSON.stringify(await buildProject(root));
    expect(output).toContain('id: \\"nullable\\"');
  });
});

it.skipIf(process.getuid?.() === 0)(
  'fails on an unreadable feature file by default and warns under strict: false',
  async () => {
    const root = setupProject('unreadable', KEPT_FEATURE.replace('kept', 'x'));
    chmodSync(resolve(root, 'src', 'features', DROPPED_FILE), 0o000);
    await expectBuildFailure(root, 'Could not read');
    await expectDroppedWithWarning(root, 'Could not read');
  },
);

describe('featureMetadataPlugin strict mode when the feature glob fails', () => {
  const nonStringInclude = { include: 42 as unknown as string };

  it('fails the build by default, naming the pattern', async () => {
    const root = setupProject('glob-failure-strict');
    await expect(buildProject(root, nonStringInclude)).rejects.toThrow(
      'Glob failed for pattern "42"',
    );
  });

  it('fails the build by default when the glob matches no file', async () => {
    const failure = buildProject(setupProject('no-match'), { include: 'x/*' });
    await expect(failure).rejects.toThrow('No feature file matches "x/*"');
  });

  it('warns and builds with no features under strict: false', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = setupProject('glob-failure-loose');
    const output = await buildProject(root, {
      ...nonStringInclude,
      strict: false,
    });
    expect(JSON.stringify(output)).not.toContain('id: \\"kept\\"');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Glob failed for pattern "42"'),
    );
  });
});
