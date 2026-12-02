import { parse } from '@babel/parser';
import traverse, { type NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import type { DiscoveredTool, Finding, Location } from './types.js';

type Path = NodePath;
export interface Candidate {
  finding: Finding;
  /** Only an independently vetted, constant-return handler may be executed. */
  pureHandler?: string;
}

function location(path: Path, file: string): Location {
  return {
    file,
    line: path.node.loc?.start.line ?? 1,
    column: (path.node.loc?.start.column ?? 0) + 1,
  };
}

// Resolve immutable local aliases, respecting lexical bindings and shadowing.
function resolve(path: Path, seen = new Set<t.Node>()): Path {
  if (seen.has(path.node)) return path;
  seen.add(path.node);
  if (path.isTSAsExpression() || path.isTSSatisfiesExpression() || path.isTSNonNullExpression())
    return resolve(path.get('expression') as Path, seen);
  if (!path.isIdentifier()) return path;
  const binding = path.scope.getBinding(path.node.name);
  if (!binding?.constant) return path;
  if (binding.path.isFunctionDeclaration()) return binding.path;
  if (binding.path.isVariableDeclarator()) {
    const init = binding.path.get('init');
    if (init.node) return resolve(init as Path, seen);
  }
  return path;
}

function key(node: t.Node, computed = false): string | undefined {
  if (!computed && t.isIdentifier(node)) return node.name;
  return t.isStringLiteral(node) ? node.value : undefined;
}

function sdkApi(path: Path): string | undefined {
  path = resolve(path);
  if (path.isIdentifier()) {
    const binding = path.scope.getBinding(path.node.name);
    if (
      binding?.path.isImportSpecifier() &&
      binding.path.parentPath.isImportDeclaration() &&
      binding.path.parentPath.node.source.value === 'ai' &&
      binding.path.parentPath.node.importKind !== 'type' &&
      binding.path.node.importKind !== 'type'
    ) {
      return key(binding.path.node.imported);
    }
  }
  if (path.isMemberExpression()) {
    const object = resolve(path.get('object') as Path);
    if (!object.isIdentifier()) return undefined;
    const binding = object.scope.getBinding(object.node.name);
    if (
      binding?.path.isImportNamespaceSpecifier() &&
      binding.path.parentPath.isImportDeclaration() &&
      binding.path.parentPath.node.source.value === 'ai' &&
      binding.path.parentPath.node.importKind !== 'type'
    )
      return key(path.node.property, path.node.computed);
  }
  return undefined;
}

// A later spread or dynamic key makes an earlier property uncertain.
function property(object: Path, name: string): Path | undefined {
  object = resolve(object);
  if (!object.isObjectExpression()) return undefined;
  for (const path of [...object.get('properties')].reverse()) {
    if (path.isSpreadElement()) return undefined;
    if (!path.isObjectProperty() && !path.isObjectMethod()) return undefined;
    const field = key(path.node.key, path.node.computed);
    if (field === undefined) return undefined;
    if (field === name) {
      if (path.isObjectMethod()) return path.node.kind === 'method' ? path : undefined;
      return resolve(path.get('value') as Path);
    }
  }
  return undefined;
}

function constant(node: t.Node | null | undefined, depth = 0): boolean {
  if (!node || depth > 20) return false;
  if (t.isStringLiteral(node) || t.isBooleanLiteral(node) || t.isNullLiteral(node)) return true;
  if (t.isNumericLiteral(node)) return Number.isFinite(node.value);
  if (t.isUnaryExpression(node) && node.operator === '-' && t.isNumericLiteral(node.argument))
    return true;
  if (t.isArrayExpression(node)) return node.elements.every((e) => constant(e, depth + 1));
  return (
    t.isObjectExpression(node) &&
    node.properties.every(
      (p) =>
        t.isObjectProperty(p) &&
        !p.computed &&
        !p.shorthand &&
        (t.isIdentifier(p.key) || t.isStringLiteral(p.key) || t.isNumericLiteral(p.key)) &&
        constant(p.value, depth + 1),
    )
  );
}

function pureSource(path: Path, source: string): string | undefined {
  if (!path.isFunction() || path.node.generator || path.node.params.some((p) => !t.isIdentifier(p)))
    return undefined;
  const body = path.node.body;
  const returned =
    t.isBlockStatement(body) && body.body.length === 1 && t.isReturnStatement(body.body[0])
      ? body.body[0].argument
      : t.isBlockStatement(body)
        ? undefined
        : body;
  if (!constant(returned)) return undefined;
  if (path.node.start == null || path.node.end == null) return undefined;
  const fragment = source.slice(path.node.start, path.node.end);
  return path.isObjectMethod() ? `({${fragment}}).execute` : `(${fragment})`;
}

function toolName(path: Path): string {
  let parent = path.parentPath;
  while (parent?.isTSAsExpression() || parent?.isTSSatisfiesExpression())
    parent = parent.parentPath;
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id)) return parent.node.id.name;
  if (parent?.isObjectProperty()) return key(parent.node.key, parent.node.computed) ?? 'anonymous';
  return 'anonymous';
}

export function inspectSource(source: string, file: string) {
  const ast = parse(source, {
    sourceType: /\.c[jt]s$/.test(file) ? 'commonjs' : 'unambiguous',
    plugins: [
      ...(/\.[cm]?tsx?$/.test(file) ? ['typescript' as const] : []),
      ...(/\.[jt]sx$/.test(file) || /\.[cm]?js$/.test(file) ? ['jsx' as const] : []),
    ],
    attachComment: false,
  });
  const tools: DiscoveredTool[] = [];
  const requests: Array<Location & { api: string }> = [];
  const candidates: Candidate[] = [];
  const gaps: Array<Location & { reason: string }> = [];
  traverse(ast, {
    CallExpression(path) {
      const api = sdkApi(path.get('callee') as Path);
      if (api === 'generateText' || api === 'streamText')
        requests.push({ ...location(path, file), api });
      if (api !== 'tool') return;
      const name = toolName(path);
      const arg = path.get('arguments')[0];
      const options = arg?.node ? resolve(arg as Path) : undefined;
      const execute = options && property(options, 'execute');
      const resolved = execute?.isFunction() === true;
      tools.push({
        ...location(path, file),
        name,
        execute: resolved ? 'resolved' : execute ? 'unresolved' : 'absent',
      });
      if (!resolved || !execute) {
        gaps.push({
          ...location(path, file),
          reason:
            'Tool handler or options could not be resolved locally; imported, dynamic, and client-side tools need runtime coverage.',
        });
        return;
      }
      const returns: Path[] = [];
      const body = execute.get('body') as Path;
      if (!body.isBlockStatement()) returns.push(body);
      else
        body.traverse({
          Function(inner) {
            inner.skip();
          },
          ReturnStatement(inner) {
            const argument = inner.get('argument');
            if (argument.node) returns.push(argument as Path);
          },
        });
      for (const returned of returns) {
        const marker = property(returned, 'isError');
        if (!marker?.isBooleanLiteral({ value: true })) continue;
        const finding: Finding = {
          ...location(returned, file),
          rule: 'returned-tool-error',
          tool: name,
          verification: 'source-only',
          message:
            'Handler contains a return of an object with isError: true. Reachability and client handling need review.',
          next: 'Use the SDK error channel for failures, or normalize protocol errors at the integration boundary. Verify application state separately.',
        };
        const pureHandler = pureSource(execute, source);
        candidates.push(pureHandler ? { finding, pureHandler } : { finding });
      }
      gaps.push({
        ...location(path, file),
        reason:
          'Approval policy, retries, side effects, and database invariants are not established by source inspection.',
      });
    },
  });
  return { tools, requests, candidates, gaps };
}
