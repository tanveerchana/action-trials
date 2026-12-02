import { readFile } from 'node:fs/promises';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

export interface ProbeResult {
  status: 'reproduced' | 'unavailable' | 'unsupported' | 'not-reproduced';
  version?: string;
}

/** Called only for a vetted function containing one constant, literal return. */
export async function probeHandler(projectFile: string, source: string): Promise<ProbeResult> {
  const require = createRequire(projectFile);
  let entry: string;
  let testEntry: string;
  let version: string | undefined;
  try {
    entry = require.resolve('ai');
    let directory = dirname(entry);
    while (true) {
      try {
        const pkg = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
        if (pkg.name === 'ai') {
          version = pkg.version;
          break;
        }
      } catch {
        /* Look for the SDK's owning package, without running its code. */
      }
      const parent = dirname(directory);
      if (parent === directory) return { status: 'unavailable' };
      directory = parent;
    }
    if (typeof version !== 'string' || !/^7\./.test(version))
      return version ? { status: 'unsupported', version } : { status: 'unavailable' };
    testEntry = require.resolve('ai/test');
  } catch {
    return { status: 'unavailable' };
  }
  const { generateText, jsonSchema, tool } = await import(pathToFileURL(entry).href);
  const { MockLanguageModelV3 } = await import(pathToFileURL(testEntry).href);
  // No application module is imported. The parser has excluded calls, references,
  // accessors, spreads, default parameters, and all executable statements.
  const execute = runInNewContext(stripTypeScriptTypes(source), Object.create(null), {
    timeout: 1000,
  });
  const result = await generateText({
    model: new MockLanguageModelV3({
      doGenerate: async () => ({
        content: [
          { type: 'tool-call', toolCallId: 'inspection-1', toolName: 'action', input: '{}' },
        ],
        finishReason: { unified: 'stop', raw: 'stop' },
        usage: {
          inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 1, text: 1, reasoning: undefined },
        },
        warnings: [],
      }),
    }),
    prompt: 'Exercise the isolated tool contract.',
    tools: {
      action: tool({
        inputSchema: jsonSchema({ type: 'object', properties: {}, additionalProperties: false }),
        execute,
      }),
    },
  });
  const reproduced = result.content.some((part: { type: string }) => part.type === 'tool-result');
  return { status: reproduced ? 'reproduced' : 'not-reproduced', version };
}
