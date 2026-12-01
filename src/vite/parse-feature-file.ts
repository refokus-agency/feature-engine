import { parse } from 'acorn';
import type {
  ArrayExpression,
  CallExpression,
  ExportDefaultDeclaration,
  Expression,
  Identifier,
  Literal,
  ObjectExpression,
  Program,
  Property,
  SpreadElement,
  UnaryExpression,
} from 'acorn';

/** Static metadata extracted from a `.feature.js` file via AST analysis. */
export interface ParsedFeatureMeta {
  id: string;
  selectors: string[];
  priority: number;
  global: boolean;
  dependencies: string[];
  timeout: number | null;
  enabled: boolean;
}

const METADATA_KEYS = [
  'id',
  'selectors',
  'priority',
  'global',
  'dependencies',
  'enabled',
  'timeout',
] as const;

const REQUIRED_KEYS = ['id', 'selectors', 'priority'] as const;

const NULLABLE_KEYS: readonly string[] = ['global', 'timeout'];

/**
 * Receives a feature file left out of the build and the reason. The Vite
 * plugin turns it into a build error or a warning.
 */
export type SkipReporter = (filePath: string, reason: string) => void;

function getPropName(prop: Property): string {
  if (prop.key.type === 'Identifier') return (prop.key as Identifier).name;
  return String((prop.key as Literal).value);
}

type LiteralValue = string | number | boolean | null | string[];

function extractLiteralValue(
  node: Expression | SpreadElement | null,
): LiteralValue | undefined {
  if (!node) return undefined;

  if (node.type === 'Literal') {
    const literal = node as Literal;
    if (literal.value === null && literal.raw !== 'null') return undefined;
    return literal.value as LiteralValue;
  }

  if (node.type === 'ArrayExpression') {
    const arr = node as ArrayExpression;
    const values: string[] = [];
    for (const el of arr.elements) {
      if (
        !el ||
        el.type !== 'Literal' ||
        typeof (el as Literal).value !== 'string'
      )
        return undefined;
      values.push((el as Literal).value as string);
    }
    return values;
  }

  if (node.type === 'UnaryExpression') {
    const unary = node as unknown as UnaryExpression;
    if (unary.operator === '-' && unary.argument.type === 'Literal') {
      const num = -(unary.argument as Literal).value! as number;
      if (!Number.isFinite(num)) return undefined;
      return num;
    }
  }

  return undefined;
}

function parseSource(
  source: string,
  filePath: string,
  onSkip: SkipReporter,
): Program | null {
  try {
    return parse(source, { ecmaVersion: 2022, sourceType: 'module' });
  } catch {
    onSkip(filePath, 'Failed to parse');
    return null;
  }
}

function findDefineFeatureArg(ast: Program): ObjectExpression | null {
  for (const node of ast.body) {
    if (node.type === 'ExportDefaultDeclaration') {
      const decl = (node as ExportDefaultDeclaration).declaration;
      if (decl.type === 'CallExpression') {
        const call = decl as unknown as CallExpression;
        const callee = call.callee;
        if (
          callee.type === 'Identifier' &&
          (callee as Identifier).name === 'defineFeature' &&
          call.arguments.length === 1 &&
          call.arguments[0]!.type === 'ObjectExpression'
        ) {
          return call.arguments[0] as unknown as ObjectExpression;
        }
      }
    }
  }
  return null;
}

function extractMetadata(
  objectNode: ObjectExpression,
  filePath: string,
  onSkip: SkipReporter,
): ParsedFeatureMeta | null {
  const metadata: Record<string, unknown> = {};

  for (const prop of objectNode.properties) {
    if (prop.type !== 'Property') {
      onSkip(filePath, 'Spread element in defineFeature()');
      return null;
    }
    if ((prop as Property).computed) {
      onSkip(filePath, 'Computed key in defineFeature()');
      return null;
    }

    const key = getPropName(prop as Property);

    if ((METADATA_KEYS as readonly string[]).includes(key)) {
      const value = extractLiteralValue((prop as Property).value);
      if (value === null && NULLABLE_KEYS.includes(key)) continue;
      if (value === undefined) {
        onSkip(filePath, `Non-literal value for "${key}"`);
        return null;
      }
      if (key === 'id' && typeof value !== 'string') {
        onSkip(filePath, '"id" must be a string literal');
        return null;
      }
      if (key === 'priority' && typeof value !== 'number') {
        onSkip(filePath, '"priority" must be a numeric literal');
        return null;
      }
      if (key === 'global' && typeof value !== 'boolean') {
        onSkip(filePath, '"global" must be a boolean literal');
        return null;
      }
      if (key === 'timeout' && (typeof value !== 'number' || value <= 0)) {
        onSkip(filePath, '"timeout" must be a positive number');
        return null;
      }
      if (key === 'enabled' && typeof value !== 'boolean') {
        onSkip(filePath, '"enabled" must be a boolean literal');
        return null;
      }
      if (
        (key === 'selectors' || key === 'dependencies') &&
        !Array.isArray(value)
      ) {
        onSkip(filePath, `"${key}" must be an array of string literals`);
        return null;
      }
      metadata[key] = value;
    }
  }

  for (const key of REQUIRED_KEYS) {
    if (metadata[key] == null) {
      onSkip(filePath, `Missing required field "${key}"`);
      return null;
    }
  }

  const propKeys = objectNode.properties.map((p) => getPropName(p as Property));

  if (!propKeys.includes('onSetup') && !propKeys.includes('onEach')) {
    onSkip(filePath, 'No onSetup or onEach found');
    return null;
  }

  return {
    id: metadata.id as string,
    selectors: metadata.selectors as string[],
    priority: metadata.priority as number,
    global: (metadata.global as boolean) ?? false,
    dependencies: (metadata.dependencies as string[]) ?? [],
    timeout: (metadata.timeout as number) ?? null,
    enabled: (metadata.enabled as boolean) ?? true,
  };
}

export function parseFeatureFile(
  code: string,
  filePath: string,
  onSkip: SkipReporter,
): ParsedFeatureMeta | null {
  const ast = parseSource(code, filePath, onSkip);
  if (!ast) return null;

  const objectNode = findDefineFeatureArg(ast);
  if (!objectNode) {
    onSkip(filePath, 'No valid defineFeature() call found');
    return null;
  }

  return extractMetadata(objectNode, filePath, onSkip);
}
