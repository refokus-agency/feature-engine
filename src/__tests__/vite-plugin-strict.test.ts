// @vitest-environment node
import { afterAll, describe, expect, it, vi } from 'vitest';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { build } from 'vite';
import { featureMetadataPlugin } from '../vite/index.ts';
import type { FeatureMetadataPluginOptions } from '../vite/index.ts';

const TMP_ROOT = resolve(tmpdir(), `vite-plugin-strict-test-${process.pid}`);

function featureSource(props: string): string {
  return `import { defineFeature } from '@refokus-agency/feature-engine';\nexport default defineFeature({\n${props}\n});\n`;
}

const GOOD_FEATURE = featureSource(
  `id: "good", selectors: ["[data-good]"], priority: 1, onSetup() {}`,
);

interface SkipPath {
  name: string;
  files: Record<string, string>;
  reason: string;
  dropped: string;
  unreadable?: boolean;
}

const SKIP_PATHS: SkipPath[] = [
  {
    name: 'a file that does not parse',
    files: { 'bad.feature.js': 'export default {{{' },
    reason: 'Failed to parse',
    dropped: 'bad.feature.js',
  },
  {
    name: 'no default-exported defineFeature() call',
    files: {
      'dropped.feature.js': 'export default { id: "plain" };\n',
    },
    reason: 'No valid defineFeature() call',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-literal metadata value',
    files: {
      'dropped.feature.js': featureSource(
        `id: ID, selectors: ["[data-x]"], priority: 1, onSetup() {}`,
      ),
    },
    reason: 'Non-literal value for "id"',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-string id',
    files: {
      'dropped.feature.js': featureSource(
        `id: 7, selectors: ["[data-x]"], priority: 1, onSetup() {}`,
      ),
    },
    reason: '"id" must be a string literal',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-numeric priority',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: "high", onSetup() {}`,
      ),
    },
    reason: '"priority" must be a numeric literal',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-boolean global',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: 1, global: "yes", onSetup() {}`,
      ),
    },
    reason: '"global" must be a boolean literal',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-positive timeout',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: 1, timeout: 0, onSetup() {}`,
      ),
    },
    reason: '"timeout" must be a positive number',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-boolean enabled',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: 1, enabled: 1, onSetup() {}`,
      ),
    },
    reason: '"enabled" must be a boolean literal',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a non-array selectors',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: "[data-x]", priority: 1, onSetup() {}`,
      ),
    },
    reason: '"selectors" must be an array of string literals',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a missing required field',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], onSetup() {}`,
      ),
    },
    reason: 'Missing required field "priority"',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'no onSetup or onEach hook',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: 1`,
      ),
    },
    reason: 'No onSetup or onEach found',
    dropped: 'dropped.feature.js',
  },
  {
    name: 'a duplicate feature id',
    files: {
      'dropped.feature.js': featureSource(
        `id: "good", selectors: ["[data-dupe]"], priority: 2, onSetup() {}`,
      ),
    },
    reason: 'Duplicate feature ID "good"',
    dropped: '/src/features/',
  },
  {
    name: 'a file that cannot be read',
    files: {
      'dropped.feature.js': featureSource(
        `id: "x", selectors: ["[data-x]"], priority: 1, onSetup() {}`,
      ),
    },
    reason: 'Could not read',
    dropped: 'dropped.feature.js',
    unreadable: true,
  },
];

const RUNNING_AS_ROOT = process.getuid?.() === 0;

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function setupProject(
  name: string,
  files: Record<string, string>,
  unreadable = false,
): string {
  const root = resolve(TMP_ROOT, name);
  const featuresDir = resolve(root, 'src', 'features');
  mkdirSync(featuresDir, { recursive: true });
  writeFileSync(
    resolve(root, 'src', 'main.js'),
    "import features from 'virtual:feature-metadata';\nexport default features.map((f) => f.id);\n",
    'utf-8',
  );
  for (const [fileName, content] of Object.entries({
    'good.feature.js': GOOD_FEATURE,
    ...files,
  })) {
    writeFileSync(resolve(featuresDir, fileName), content, 'utf-8');
  }
  if (unreadable) {
    for (const fileName of Object.keys(files)) {
      chmodSync(resolve(featuresDir, fileName), 0o000);
    }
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

afterAll(() => {
  rmSync(TMP_ROOT, { recursive: true, force: true });
});

describe('featureMetadataPlugin strict mode', () => {
  describe.each(SKIP_PATHS)('$name', (skipPath) => {
    const { name, files, reason, dropped } = skipPath;
    const unreadable = skipPath.unreadable ?? false;
    const slug = name.replace(/\W+/g, '-');

    it.skipIf(unreadable && RUNNING_AS_ROOT)(
      'fails the build by default, naming the file and the reason',
      async () => {
        const root = setupProject(`${slug}-strict`, files, unreadable);
        const failure = buildProject(root);
        await expect(failure).rejects.toThrow(reason);
        await expect(failure).rejects.toThrow(dropped);
      },
    );

    it.skipIf(unreadable && RUNNING_AS_ROOT)(
      'warns and builds the remaining features under strict: false',
      async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        const root = setupProject(`${slug}-loose`, files, unreadable);
        const output = await buildProject(root, { strict: false });
        expect(JSON.stringify(output)).toContain('id: \\"good\\"');
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringMatching(
            new RegExp(`${escapeRegExp(reason)}.*${escapeRegExp(dropped)}`),
          ),
        );
      },
    );
  });
});

describe('featureMetadataPlugin strict mode when the feature glob fails', () => {
  const nonStringInclude = { include: 42 as unknown as string };

  it('fails the build by default, naming the pattern', async () => {
    const root = setupProject('glob-failure-strict', {});
    await expect(buildProject(root, nonStringInclude)).rejects.toThrow(
      'Glob failed for pattern "42"',
    );
  });

  it('warns and builds with no features under strict: false', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const root = setupProject('glob-failure-loose', {});
    const output = await buildProject(root, {
      ...nonStringInclude,
      strict: false,
    });
    expect(JSON.stringify(output)).not.toContain('id: \\"good\\"');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Glob failed for pattern "42"'),
    );
  });
});
