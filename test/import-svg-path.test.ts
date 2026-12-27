import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { expect, test } from 'vitest';

import { resolveBatchImagePaths } from '../packages/mcp/src/tools/import-image.js';
import { resolveSvgPath } from '../packages/mcp/src/tools/import-svg.js';

test('local SVG input expands before single and batch dispatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'my figwright-'));
  const path = join(dir, 'cell.svg');
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><title>Neurôn</title></svg>';
  try {
    await writeFile(path, svg);
    expect(await resolveSvgPath({ path, x: 3 })).toEqual({ svg, x: 3 });
    expect(await resolveSvgPath({ svg })).toEqual({ svg });
    const ops = [{ tool: 'import_svg', params: { path } }];
    expect(await resolveBatchImagePaths({ ops })).toEqual({
      ops: [{ tool: 'import_svg', params: { svg } }],
    });
    for (const input of [
      {},
      { path, svg },
      { path: 'https://example.org/a.svg' },
      { path: 'file.png' },
    ])
      await expect(resolveSvgPath(input)).rejects.toThrow(/import_svg:/);
    for (const content of ['<html/>', '<svg><script/></svg>', 'x'.repeat(3000001)]) {
      await writeFile(path, content);
      await expect(resolveSvgPath({ path })).rejects.toThrow(/INVALID_SVG|INVALID_ASSET_OR_LIMIT/);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
