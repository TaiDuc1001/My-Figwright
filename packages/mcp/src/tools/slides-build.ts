import { readFile, stat } from 'node:fs/promises';

import { SlideBuildSchema, SlideSourceSchema } from '@figwright/shared';

import { resolveImagePath } from './import-image.js';
import type { ToolSpec } from './spec.js';

export const slidesBuildTool: ToolSpec = {
  name: 'slides_build',
  kind: 'write',
  inputSchema: SlideBuildSchema,
  description:
    'Build editable slides in one request after slides_read. Default limit 32 slides; offset, maxChunkSlides, maxChunkNodes, and maxChunkBytes require chunked: true (up to 100 specs), with bounds evaluated on expanded specs (counting template descendants and unique referenced assets per chunk). Continue from nextOffset using a fresh operationId and revision (never implicitly retry). Define reusable layouts (with optional extends) and reference via slide.layout with textOverrides and extra layers. Omit id to append, templateId clones a slide, id edits in place. slots target a text layer key or ID and require expected old text on existing slides. List frames before children using parent key. Use local assets by path once per batch (PNG/JPEG/GIF/SVG/MP4). Table creates editable frames and text. Preview validates. After disconnect query operationId before proceeding.',
};
export const slidesSourceTool: ToolSpec = {
  name: 'slides_source',
  kind: 'read',
  inputSchema: SlideSourceSchema,
  description:
    'Read a Design frame as editable slides_build layer data. Check unsupported items before switching files with use_file. Never rasterizes.',
};
export async function resolveSlideAssets(raw: Record<string, unknown>) {
  const args = SlideBuildSchema.parse(raw);
  if (!args.chunked) {
    if (args.slides.length > 32) throw Error('BUILD_LIMIT');
    if (args.offset !== undefined) throw Error('INVALID_OFFSET: offset requires chunked: true');
    if (
      args.maxChunkSlides !== undefined ||
      args.maxChunkNodes !== undefined ||
      args.maxChunkBytes !== undefined
    ) {
      throw Error(
        'INVALID_CHUNK_OPTION: maxChunkSlides, maxChunkNodes, and maxChunkBytes require chunked: true',
      );
    }
  } else if (args.offset !== undefined && args.offset >= args.slides.length) {
    throw Error('INVALID_OFFSET');
  }
  const assets = args.assets ?? [];
  const localEntries = assets.flatMap((a, i) => (a.type === 'local' ? [{ a, i }] : []));
  if (localEntries.length > 0) {
    const infos = await Promise.all(localEntries.map(({ a }) => stat(a.path)));
    let total = 0;
    for (const info of infos) {
      total += info.size;
      if (!info.isFile() || total > 3000000) throw Error('INVALID_ASSET_OR_LIMIT');
    }
    const resolved = await Promise.all(
      localEntries.map(async ({ a }) => {
        if (/\.svg$/i.test(a.path)) {
          const svg = await readFile(a.path, 'utf8');
          if (!/^\s*(?:<\?xml[^>]*>\s*)?<svg[\s>]/i.test(svg)) throw Error('INVALID_SVG');
          return { key: a.key, type: 'svg' as const, svg };
        }
        if (/\.mp4$/i.test(a.path)) {
          const data = await readFile(a.path);
          if (data.toString('ascii', 4, 8) !== 'ftyp') throw Error('INVALID_MP4');
          return { key: a.key, type: 'video' as const, data: data.toString('base64') };
        }
        const { data } = await resolveImagePath({ path: a.path }, 'slides_build');
        return { key: a.key, type: 'image' as const, data: String(data) };
      }),
    );
    for (const [idx, { i }] of localEntries.entries()) {
      args.assets![i] = resolved[idx]!;
    }
  }
  if (JSON.stringify(args).length > 4200000) throw Error('PAYLOAD_TOO_LARGE');
  return args;
}
