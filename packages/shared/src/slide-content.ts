import { z } from 'zod';

const key = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,47}$/);
const id = z.string().min(1).max(128);
const size = z.number().positive().max(16384);
const coord = z.number().min(-65536).max(65536);
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const font = z.strictObject({ family: id, style: id });
const text = z.string().max(12000);
const common = {
  key,
  parent: key.optional(),
  x: coord.optional(),
  y: coord.optional(),
  w: size.optional(),
  h: size.optional(),
  fill: color.optional(),
  opacity: z.number().min(0).max(1).optional(),
  shadow: z
    .strictObject({
      color,
      blur: z.number().nonnegative().max(500),
      x: coord,
      y: coord,
      alpha: z.number().min(0).max(1),
    })
    .optional(),
};
const shape = {
  stroke: color.optional(),
  weight: size.optional(),
  radius: z.number().nonnegative().max(8192).optional(),
};
const typography = { font: font.optional(), size: size.optional() };
const layer = z
  .discriminatedUnion('type', [
    z.strictObject({
      ...common,
      type: z.literal('text'),
      text,
      ...typography,
      align: z.enum(['LEFT', 'CENTER', 'RIGHT']).optional(),
      list: z.enum(['ORDERED', 'UNORDERED']).optional(),
      runs: z
        .array(
          z.strictObject({
            start: z.number().int().nonnegative(),
            end: z.number().int().positive(),
            ...typography,
            fill: color.optional(),
          }),
        )
        .max(100)
        .optional(),
    }),
    z.strictObject({ ...common, type: z.literal('rect'), ...shape }),
    z.strictObject({
      ...common,
      type: z.literal('ellipse'),
      stroke: shape.stroke,
      weight: shape.weight,
    }),
    z.strictObject({
      ...common,
      type: z.literal('frame'),
      ...shape,
      layout: z.enum(['HORIZONTAL', 'VERTICAL']).optional(),
      gap: coord.optional(),
      padding: z.number().nonnegative().max(1024).optional(),
    }),
    z.strictObject({
      ...common,
      type: z.literal('vector'),
      path: z.string().min(1).max(32000),
      stroke: shape.stroke,
      weight: shape.weight,
    }),
    z.strictObject({
      ...common,
      type: z.literal('media'),
      asset: key,
      fit: z.enum(['FIT', 'FILL']).optional(),
    }),
    z.strictObject({
      ...common,
      type: z.literal('table'),
      cells: z.array(z.array(text).min(1).max(20)).min(1).max(40),
      ...typography,
    }),
  ])
  .meta({ id: 'SlideBuildLayer' });
const asset = z.discriminatedUnion('type', [
  z.strictObject({ key, type: z.literal('svg'), svg: z.string().min(1).max(100000) }),
  z.strictObject({ key, type: z.literal('image'), data: z.string().min(1).max(4000000) }),
  z.strictObject({ key, type: z.literal('video'), data: z.string().min(1).max(4000000) }),
  z.strictObject({ key, type: z.literal('local'), path: z.string().min(1).max(2048) }),
]);
const MAX_LAYOUTS = 32;
const MAX_SLIDE_LAYERS = 200;
const MAX_EXPANDED_SLIDES_BYTES = 4200000;
const utf8Bytes = (s: string) => {
  let bytes = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) bytes += 1;
    else if (c < 0x800) bytes += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
};
type LayoutIssue = {
  path: (string | number)[];
  message: string;
};
type RawSlideLayout = {
  extends?: string | undefined;
  layers: SlideLayer[];
};
type RawSlideSpec = {
  key: string;
  id?: string | undefined;
  templateId?: string | undefined;
  background?: string | undefined;
  skip?: boolean | undefined;
  layout?: string | undefined;
  textOverrides?: Record<string, string> | undefined;
  slots?: { key: string; text: string; expected?: string | undefined }[] | undefined;
  layers?: SlideLayer[] | undefined;
};
type RawBuildArgs = {
  revision: string;
  operationId: string;
  preview?: boolean | undefined;
  chunked?: boolean | undefined;
  offset?: number | undefined;
  maxChunkSlides?: number | undefined;
  maxChunkNodes?: number | undefined;
  maxChunkBytes?: number | undefined;
  theme?:
    | {
        background?: string | undefined;
        ink?: string | undefined;
        accent?: string | undefined;
        font?: { family: string; style: string } | undefined;
        size?: number | undefined;
      }
    | undefined;
  assets?:
    | (
        | { key: string; type: 'svg'; svg: string }
        | { key: string; type: 'image'; data: string }
        | { key: string; type: 'video'; data: string }
        | { key: string; type: 'local'; path: string }
      )[]
    | undefined;
  layouts?: Record<string, RawSlideLayout> | undefined;
  slides: RawSlideSpec[];
};
function analyzeAndExpandLayouts<T extends RawBuildArgs>(
  args: T,
): {
  expanded: T;
  issues: LayoutIssue[];
} {
  const issues: LayoutIssue[] = [];
  const layoutEntries = Object.entries(args.layouts ?? {});
  if (layoutEntries.length > MAX_LAYOUTS) {
    issues.push({
      path: ['layouts'],
      message: `LAYOUT_LIMIT: at most ${MAX_LAYOUTS} layouts are allowed`,
    });
  }
  const layoutMap = new Map(layoutEntries);
  const resolved = new Map<string, SlideLayer[]>();
  const visiting = new Set<string>();
  const failedLayouts = new Set<string>();
  const resolveLayout = (name: string): SlideLayer[] | null => {
    const cached = resolved.get(name);
    if (cached) return cached;
    if (failedLayouts.has(name)) return null;
    const def = layoutMap.get(name);
    if (!def) return null;
    if (visiting.has(name)) {
      issues.push({
        path: ['layouts', name, 'extends'],
        message: `LAYOUT_CYCLE: cyclic layout inheritance involving '${name}'`,
      });
      failedLayouts.add(name);
      return null;
    }
    visiting.add(name);
    let parentLayers: SlideLayer[] = [];
    if (def.extends !== undefined) {
      if (!layoutMap.has(def.extends)) {
        issues.push({
          path: ['layouts', name, 'extends'],
          message: `UNKNOWN_LAYOUT: layout '${name}' extends unknown layout '${def.extends}'`,
        });
        failedLayouts.add(name);
        visiting.delete(name);
        return null;
      }
      const parent = resolveLayout(def.extends);
      if (!parent) {
        failedLayouts.add(name);
        visiting.delete(name);
        return null;
      }
      parentLayers = parent;
    }
    visiting.delete(name);
    const seen = new Set<string>(parentLayers.map(l => l.key));
    for (const [idx, l] of def.layers.entries()) {
      if (seen.has(l.key)) {
        issues.push({
          path: ['layouts', name, 'layers', idx, 'key'],
          message: `DUPLICATE_LAYER: duplicate layer key '${l.key}' in layout '${name}'`,
        });
        failedLayouts.add(name);
        return null;
      }
      seen.add(l.key);
    }
    const combined = [...parentLayers, ...def.layers];
    if (combined.length > MAX_SLIDE_LAYERS) {
      issues.push({
        path: ['layouts', name, 'layers'],
        message: `LAYER_LIMIT: layout '${name}' exceeds ${MAX_SLIDE_LAYERS} layers`,
      });
      failedLayouts.add(name);
      return null;
    }
    resolved.set(name, combined);
    return combined;
  };
  for (const [name] of layoutEntries) {
    resolveLayout(name);
  }
  const expandedSlides = args.slides.map((slide, slideIdx) => {
    if (slide.textOverrides !== undefined && slide.layout === undefined) {
      issues.push({
        path: ['slides', slideIdx, 'textOverrides'],
        message: 'INVALID_TEXT_OVERRIDES: textOverrides requires slide.layout',
      });
    }
    let layoutLayers: SlideLayer[] = [];
    if (slide.layout !== undefined) {
      if (!layoutMap.has(slide.layout)) {
        issues.push({
          path: ['slides', slideIdx, 'layout'],
          message: `UNKNOWN_LAYOUT: unknown layout '${slide.layout}'`,
        });
      } else {
        const base = resolved.get(slide.layout);
        if (base) {
          layoutLayers = base.slice();
          if (slide.textOverrides !== undefined) {
            const byKey = new Map<string, { index: number; layer: SlideLayer }>();
            for (const [index, l] of layoutLayers.entries()) {
              byKey.set(l.key, { index, layer: l });
            }
            for (const [overrideKey, overrideText] of Object.entries(slide.textOverrides)) {
              const target = byKey.get(overrideKey);
              if (!target) {
                issues.push({
                  path: ['slides', slideIdx, 'textOverrides', overrideKey],
                  message: `UNKNOWN_OVERRIDE_KEY: unknown layer key '${overrideKey}' in layout '${slide.layout}'`,
                });
              } else if (target.layer.type !== 'text') {
                issues.push({
                  path: ['slides', slideIdx, 'textOverrides', overrideKey],
                  message: `INVALID_OVERRIDE_TARGET: layer '${overrideKey}' is '${target.layer.type}', expected 'text'`,
                });
              } else {
                layoutLayers[target.index] = { ...target.layer, text: overrideText };
              }
            }
          }
        }
      }
    }
    const seenKeys = new Set<string>(layoutLayers.map(l => l.key));
    const ownLayers = slide.layers ?? [];
    for (const [layerIdx, l] of ownLayers.entries()) {
      if (seenKeys.has(l.key)) {
        issues.push({
          path: ['slides', slideIdx, 'layers', layerIdx, 'key'],
          message: `DUPLICATE_LAYER: duplicate layer key '${l.key}' on slide '${slide.key}'`,
        });
      } else {
        seenKeys.add(l.key);
      }
    }
    const mergedLayers = [...layoutLayers, ...ownLayers];
    if (mergedLayers.length > MAX_SLIDE_LAYERS) {
      issues.push({
        path: ['slides', slideIdx, 'layers'],
        message: `LAYER_LIMIT: slide '${slide.key}' exceeds ${MAX_SLIDE_LAYERS} layers`,
      });
    }
    const { layout: _layout, textOverrides: _textOverrides, ...restSlide } = slide;
    if (slide.layout === undefined && slide.layers === undefined) {
      return restSlide;
    }
    return { ...restSlide, layers: mergedLayers };
  });
  if (utf8Bytes(JSON.stringify(expandedSlides)) > MAX_EXPANDED_SLIDES_BYTES) {
    issues.push({
      path: ['slides'],
      message: `PAYLOAD_TOO_LARGE: expanded slides payload exceeds ${MAX_EXPANDED_SLIDES_BYTES} bytes`,
    });
  }
  const { layouts: _layouts, ...restArgs } = args;
  return {
    expanded: { ...restArgs, slides: expandedSlides } as T,
    issues,
  };
}
export const SlideBuildSchema = z
  .strictObject({
    revision: id,
    operationId: id,
    preview: z.boolean().optional(),
    chunked: z.boolean().optional(),
    offset: z.number().int().nonnegative().optional(),
    maxChunkSlides: z.number().int().min(1).max(32).optional(),
    maxChunkNodes: z.number().int().min(1).max(500).optional(),
    maxChunkBytes: z.number().int().min(1024).max(2000000).optional(),
    theme: z
      .strictObject({
        background: color.optional(),
        ink: color.optional(),
        accent: color.optional(),
        ...typography,
      })
      .optional(),
    assets: z.array(asset).max(32).optional(),
    layouts: z
      .record(
        key,
        z.strictObject({
          extends: key.optional(),
          layers: z.array(layer).max(200),
        }),
      )
      .optional(),
    slides: z
      .array(
        z.strictObject({
          key,
          id: id.optional(),
          templateId: id.optional(),
          background: color.optional(),
          skip: z.boolean().optional(),
          layout: key.optional(),
          textOverrides: z.record(key, text).optional(),
          slots: z
            .array(z.strictObject({ key: id, text, expected: text.optional() }))
            .max(100)
            .optional(),
          layers: z.array(layer).max(200).optional(),
        }),
      )
      .min(1)
      .max(100),
  })
  .superRefine((args, ctx) => {
    if (args.chunked !== true) {
      if (args.offset !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['offset'],
          message: 'INVALID_OFFSET: offset requires chunked: true',
        });
      }
      for (const field of ['maxChunkSlides', 'maxChunkNodes', 'maxChunkBytes'] as const) {
        if (args[field] !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: [field],
            message: `INVALID_CHUNK_OPTION: ${field} requires chunked: true`,
          });
        }
      }
    } else if (args.offset !== undefined && args.offset >= args.slides.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['offset'],
        message: 'INVALID_OFFSET: offset must be less than slides.length',
      });
    }
    const { issues } = analyzeAndExpandLayouts(args);
    for (const issue of issues) {
      ctx.addIssue({
        code: 'custom',
        path: issue.path,
        message: issue.message,
      });
    }
  });
export const SlideSourceSchema = z.strictObject({ frameId: id });
export type BuildArgs = z.infer<typeof SlideBuildSchema>;
export type SlideLayer = NonNullable<BuildArgs['slides'][number]['layers']>[number];
export function expandSlideLayouts(args: BuildArgs): BuildArgs {
  const { expanded, issues } = analyzeAndExpandLayouts(args);
  if (issues.length > 0) throw Error(issues[0]!.message);
  return expanded;
}
