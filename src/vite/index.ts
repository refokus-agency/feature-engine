import { readFileSync, globSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { serializeForCodeContext } from './escape-js.ts';
import { parseFeatureFile } from './parse-feature-file.ts';
import type { ParsedFeatureMeta, SkipReporter } from './parse-feature-file.ts';

export type { ParsedFeatureMeta } from './parse-feature-file.ts';

/** Options for the `featureMetadataPlugin` Vite plugin. */
export interface FeatureMetadataPluginOptions {
  include?: string;
  /**
   * Fail the build when a feature file is left out of it, or when the feature
   * glob fails. Defaults to `true`; `false` warns and skips instead. The
   * README's `featureMetadataPlugin` section lists every reason.
   */
  strict?: boolean;
}

const VIRTUAL_MODULE_ID = 'virtual:feature-metadata';
const RESOLVED_VIRTUAL_ID = '\0' + VIRTUAL_MODULE_ID;

function findFeatureFiles(
  srcDir: string,
  pattern: string,
  report: (message: string) => void,
): string[] {
  try {
    return globSync(resolve(srcDir, pattern)).sort();
  } catch (err) {
    report(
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

      const report = (message: string) => {
        if (options?.strict !== false) {
          this.error(`[featureMetadataPlugin] ${message}`);
        }
        console.warn(`[featureMetadataPlugin] ${message} — skipping`);
      };
      const onSkip: SkipReporter = (filePath, reason) =>
        report(`${reason} in ${filePath}`);
      const pattern = options?.include ?? 'features/**/*.feature.js';
      const featureFiles = findFeatureFiles(srcDir, pattern, report);
      if (featureFiles.length === 0 && options?.strict !== false) {
        report(`No feature file matches "${pattern}"; check the include path`);
      }
      const entries: string[] = [];
      const fileById = new Map<string, string>();

      for (const filePath of featureFiles) {
        let source: string;
        try {
          source = readFileSync(filePath, 'utf-8');
        } catch {
          onSkip(filePath, 'Could not read');
          continue;
        }

        const metadata = parseFeatureFile(source, filePath, onSkip);
        if (!metadata) continue;
        if (metadata.enabled === false) continue;

        const firstFile = fileById.get(metadata.id);
        if (firstFile) {
          onSkip(
            filePath,
            `Duplicate feature ID "${metadata.id}" (already used by ${firstFile})`,
          );
          continue;
        }
        fileById.set(metadata.id, filePath);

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
