import { z } from 'zod';

const id = z.string().min(1).max(128);
const index = z.number().int().min(0).max(50000);
const label = z.string().trim().min(1).max(160);
const timing = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ON_CLICK') }),
  z.strictObject({ type: z.literal('AFTER_DELAY'), delay: z.number().min(0).max(30) }),
]);
const transition = z.strictObject({
  style: z.enum([
    'NONE',
    'DISSOLVE',
    'SMART_ANIMATE',
    'SLIDE_FROM_LEFT',
    'SLIDE_FROM_RIGHT',
    'SLIDE_FROM_TOP',
    'SLIDE_FROM_BOTTOM',
    'MOVE_FROM_LEFT',
    'MOVE_FROM_RIGHT',
    'MOVE_FROM_TOP',
    'MOVE_FROM_BOTTOM',
    'PUSH_FROM_LEFT',
    'PUSH_FROM_RIGHT',
    'PUSH_FROM_TOP',
    'PUSH_FROM_BOTTOM',
    'SLIDE_OUT_TO_LEFT',
    'SLIDE_OUT_TO_RIGHT',
    'SLIDE_OUT_TO_TOP',
    'SLIDE_OUT_TO_BOTTOM',
    'MOVE_OUT_TO_LEFT',
    'MOVE_OUT_TO_RIGHT',
    'MOVE_OUT_TO_TOP',
    'MOVE_OUT_TO_BOTTOM',
  ]),
  duration: z.number().min(0).max(10),
  curve: z.enum([
    'LINEAR',
    'EASE_IN',
    'EASE_OUT',
    'EASE_IN_AND_OUT',
    'GENTLE',
    'QUICK',
    'BOUNCY',
    'SLOW',
  ]),
  timing,
});
const place = {
  row: index.optional(),
  col: index.optional(),
  key: z
    .string()
    .regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,39}$/)
    .optional(),
};
const op = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('create'), ...place }),
  z.strictObject({ op: z.literal('duplicate'), id, ...place }),
  z.strictObject({ op: z.literal('move'), id, row: index, col: index }),
  z.strictObject({ op: z.literal('addRow'), name: label.optional() }),
  z.strictObject({ op: z.literal('renameRow'), row: index, name: label }),
  z.strictObject({ op: z.literal('reorder'), rows: z.array(z.array(id).max(5000)).max(500) }),
  z.strictObject({ op: z.literal('skip'), id, value: z.boolean() }),
  z.strictObject({ op: z.literal('transition'), id, value: transition }),
]);
const base = {
  revision: id,
  operationId: id.describe(
    'Unique operation key. Repeat unchanged only for the identical request.',
  ),
};
export const SlideEditSchema = z.strictObject({
  ...base,
  ops: z.array(op).min(1).max(64),
  preview: z.boolean().optional(),
});
export const SlideDeleteSchema = z.strictObject({
  ...base,
  ids: z.array(id).min(1).max(64),
  apply: z.boolean().optional(),
});
export const SlideViewSchema = z.strictObject({
  ...base,
  mode: z.enum(['grid', 'single-slide']),
  id: id.optional(),
});
export type SlideOp = z.infer<typeof op>;
export type SlideArgs =
  | z.infer<typeof SlideEditSchema>
  | z.infer<typeof SlideDeleteSchema>
  | z.infer<typeof SlideViewSchema>;
