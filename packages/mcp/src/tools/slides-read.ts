import { z } from 'zod';

import type { ToolSpec } from './spec.js';

export const slidesReadTool: ToolSpec = {
  name: 'slides_read',
  kind: 'read',
  description:
    'Read a Slides deck in page-tree order. Returns row lengths, slide IDs, names, zero-based ' +
    'coordinates, skipped flags, revision and nextOffset. sections contains [id,name] pairs paged by sectionOffset. ' +
    'Use compact for minimal items without names or sections, contentId for one slide or contentIds with contentCursor for multi-slide content within a 32KB payload budget, contentFields to filter layers, and exportOrder for exportPlan in presentation order excluding skipped slides. ' +
    'Check operationId after a timeout. Use list_files and use_file with sessionId if multiple files are open.',
  inputSchema: z
    .strictObject({
      contentId: z
        .string()
        .min(1)
        .max(128)
        .optional()
        .describe('Slide ID for editable layer keys, text and boxes.'),
      contentIds: z
        .array(z.string().min(1).max(128))
        .min(1)
        .max(25)
        .optional()
        .describe(
          'Up to 25 slide IDs for multi-slide layer reading within the 32KB payload budget.',
        ),
      contentCursor: z
        .strictObject({
          slideIndex: z.number().int().nonnegative(),
          layerOffset: z.number().int().nonnegative(),
        })
        .optional()
        .describe('Continuation cursor { slideIndex, layerOffset } from a prior contentIds read.'),
      layerOffset: z.number().int().nonnegative().optional(),
      operationId: z.string().min(1).max(128).optional(),
      transitions: z.boolean().optional(),
      sectionOffset: z.number().int().nonnegative().optional(),
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      compact: z.boolean().optional().describe('Return minimal items without names or sections.'),
      contentFields: z
        .array(z.enum(['key', 'text', 'box', 'parent']))
        .min(1)
        .max(4)
        .optional()
        .describe(
          'Fields to include on contentId or contentIds layers (always keeps id and type).',
        ),
      exportOrder: z
        .boolean()
        .optional()
        .describe('Return exportPlan in presentation order excluding skipped slides.'),
    })
    .superRefine((args, ctx) => {
      if (args.contentId !== undefined && args.contentIds !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['contentIds'],
          message: 'MIXED_CONTENT_TARGETS: pass either contentId or contentIds, not both',
        });
      }
      if (args.contentCursor !== undefined && args.contentIds === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['contentCursor'],
          message: 'INVALID_CONTENT_CURSOR: contentCursor requires contentIds',
        });
      }
      if (args.contentIds !== undefined) {
        if (args.layerOffset !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['layerOffset'],
            message: 'INVALID_LAYER_OFFSET: layerOffset cannot be used with contentIds',
          });
        }
        if (new Set(args.contentIds).size !== args.contentIds.length) {
          ctx.addIssue({
            code: 'custom',
            path: ['contentIds'],
            message: 'DUPLICATE_SLIDE_ID: contentIds must not contain duplicates',
          });
        }
        if (
          args.contentCursor !== undefined &&
          args.contentCursor.slideIndex >= args.contentIds.length
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['contentCursor', 'slideIndex'],
            message: 'INVALID_CONTENT_CURSOR: slideIndex must be less than contentIds.length',
          });
        }
      }
    }),
};
