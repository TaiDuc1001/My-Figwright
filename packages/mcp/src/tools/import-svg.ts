import { open } from 'node:fs/promises';

import { z } from 'zod';

import type { ToolSpec } from './spec.js';

export const IMPORT_SVG_TOOL_NAME = 'import_svg';

export const importSvgTool: ToolSpec = {
  name: IMPORT_SVG_TOOL_NAME,
  description:
    'Import an SVG and place it as editable vector nodes (a FRAME of VECTOR paths) via ' +
    'createNodeFromSvg. Supply exactly one of svg (markup) or path (local UTF-8 .svg, up to 3 MB). Prefer path for prepared files. The frame defaults to the SVG ' +
    'intrinsic size unless width/height are given. For raster photos (PNG / JPG) use import_image, ' +
    'or set_image_fill to fill an existing layer, instead; when a matching icon component already exists, create_instance it rather than re-pasting ' +
    'the SVG. Returns { ok, nodeId, name, type }.',
  inputSchema: z.object({
    path: z.string().trim().min(1).optional(),
    svg: z.string().trim().min(1).optional().describe('Raw SVG markup, e.g. "<svg …>…</svg>"'),
    name: z.string().optional().describe('Optional name for the new node'),
    parentId: z.string().optional().describe('Parent node id (default: current page)'),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().min(0).optional().describe('Override width (default: SVG intrinsic width)'),
    height: z
      .number()
      .min(0)
      .optional()
      .describe('Override height (default: SVG intrinsic height)'),
  }),
  serverOnlyArgs: ['path'],
  kind: 'write',
};

export async function resolveSvgPath(args: Record<string, unknown>) {
  const { path, ...rest } = args;
  if ((path === undefined) === (args.svg === undefined)) {
    throw Error('import_svg: provide exactly one of svg or path');
  }
  if (path === undefined) return args;
  if (
    typeof path !== 'string' ||
    !/\.svg$/i.test(path) ||
    /^(?:[a-z]+:\/\/|[\\/]{2})/i.test(path)
  ) {
    throw Error('import_svg: expected a local .svg file');
  }
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size < 1 || info.size > 3_000_000)
      throw Error('INVALID_ASSET_OR_LIMIT');
    const bytes = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < bytes.length) {
      // eslint-disable-next-line no-await-in-loop -- each short read determines the next buffer offset
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) throw Error('Incomplete SVG');
      offset += bytesRead;
    }
    const svg = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
    const root = svg
      .replace(/^<\?xml\s[^>]*>\s*/, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .trimStart();
    if (!/^<svg[\s/>]/.test(root) || /<!DOCTYPE|<!ENTITY|<script\b/i.test(svg))
      throw Error('INVALID_SVG');
    return { ...rest, svg };
  } finally {
    await file.close();
  }
}
