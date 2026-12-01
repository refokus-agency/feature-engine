import { readFileSync, globSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { serializeForCodeContext } from './escape-js.ts';
import { parseFeatureFile, warnSkip } from './parse-feature-file.ts';
import type { ParsedFeatureMeta, SkipReporter } from './parse-feature-file.ts';

export type { ParsedFeatureMeta } from './parse-feature-file.ts';

/** Options for the `featureMetadataPlugin` Vite plugin. */
export interface FeatureMetadataPluginOptions {
  include?: string;
  /**
   * Fail the build when a feature file is left out of it (unreadable,
   * unparseable, non-literal metadata, duplicate id) or when the feature glob
   * fails and leaves every feature out. Defaults to `true`.
   * Set `false` to warn and skip the file instead.
   */
  strict?: boolean;
}

const VIRTUAL_MODULE_ID = 'virtual:feature-metadata';
const RESOLVED_VIRTUAL_ID = '\0' + VIRTUAL_MODULE_ID;

function findFeatureFiles(
  srcDir: string,
  include: string | undefined,
  onSkip: SkipReporter,
): string[] {
  const pattern = include ?? 'features/**/*.feature.js';
  try {
    return globSync(resolve(srcDir, pattern));
  } catch (err) {
    onSkip(
      `Glob failed for pattern "${pattern}" in ${srcDir}, so no feature was included (${err})`,
    );
    return [];
  }
}

function buildEntry(meta: ParsedFeatureMeta, filePath: string): string {
  const s = serializeForCodeContext;
  return `  { id: ${s(meta.id)}, selectors: ${s(meta.selectors)}, priority: ${s(meta.priority)}, global: ${s(meta.global)}, dependencies: ${s(meta.dependencies)}, timeout: ${s(meta.timeout)}, load: () => import(${s(filePath)}) }`;
}

export function featureMetadataPlugin(
  options?: FeatureMetadataPluginOptions,
): Plugin {
  let srcDir: string | undefined;

  return {
    name: 'feature-metadata',

    configResolved(config) {
      srcDir = resolve(config.root, 'src');
    },

    resolveId(id) {
      if (id === VIRTUAL_MODULE_ID) {
        return RESOLVED_VIRTUAL_ID;
      }
    },

    load(id) {
      if (id !== RESOLVED_VIRTUAL_ID) return;
      if (!srcDir) {
        throw new Error(
          '[featureMetadataPlugin] configResolved has not been called yet',
        );
      }

      const onSkip: SkipReporter =
        options?.strict === false
          ? warnSkip
          : (reason) => this.error(`[featureMetadataPlugin] ${reason}`);
      const featureFiles = findFeatureFiles(srcDir, options?.include, onSkip);
      const entries: string[] = [];
      const seenIds = new Set<string>();

      for (const filePath of featureFiles) {
        let source: string;
        try {
          source = readFileSync(filePath, 'utf-8');
        } catch {
          onSkip(`Could not read ${filePath}`);
          continue;
        }

        const metadata = parseFeatureFile(source, filePath, onSkip);
        if (!metadata) continue;
        if (metadata.enabled === false) continue;

        if (seenIds.has(metadata.id)) {
          onSkip(`Duplicate feature ID "${metadata.id}" in ${filePath}`);
          continue;
        }
        seenIds.add(metadata.id);

        entries.push(buildEntry(metadata, filePath));
      }

      return `export default [\n${entries.join(',\n')}\n];\n`;
    },

    handleHotUpdate({ file, server }) {
      if (file.endsWith('.feature.js')) {
        const mod = server.moduleGraph.getModuleById(RESOLVED_VIRTUAL_ID);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          return [mod];
        }
      }
    },
  };
}
