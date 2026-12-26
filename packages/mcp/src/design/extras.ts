import { z } from 'zod';

import type { ToolSpec } from '../tools/spec.js';
const id = z.string().min(1).max(256),
  nodeId = id,
  limit = z.number().int().min(1).max(200).optional(),
  offset = z.number().int().min(0).optional();
const scope = { nodeId },
  paged = { limit, offset };
export const checks = [
  'overlap',
  'overflow',
  'alignment',
  'spacing',
  'contrast',
  'connectors',
] as const;
const entry = (description: string, shape: z.ZodRawShape) => ({
  description,
  schema: z.strictObject(shape),
});
export const extras = {
  design_page_summary: entry(
    'Top-level frames, sections and components on the active page. Compact alternative to get_document.',
    paged,
  ),
  design_tree: entry(
    'Compact tree slice, bounds relative to parent [x,y,width,height]. Default depth 2. Pass a frame ID.',
    { ...scope, depth: z.number().int().min(1).max(10).optional(), ...paged },
  ),
  design_bounds: entry('Get only IDs, names and bounds for specific nodes with no descendants.', {
    nodeIds: z.array(id).min(1).max(50),
  }),
  design_styles: entry(
    'Count visible solid fills/strokes and typography under nodeId. Set include to return one group. Each group is paged independently.',
    { ...scope, ...paged, include: z.enum(['colors', 'typography', 'both']).optional() },
  ),
  design_changes: entry(
    'Read a live subtree and store a session-local baseline (16 snapshots, 15 min). Pass previous token to diff. Use returned token with design_patch.',
    {
      ...scope,
      previous: id.optional(),
      summaryOnly: z
        .boolean()
        .optional()
        .describe('Return just token and counts when preparing a patch.'),
      limit,
    },
  ),
  design_patch: entry(
    'Preview partial updates by stable ID inside a design_changes snapshot. Set apply=true to commit one verified batch. Skips unchanged fields and refuses stale snapshots. fillHex is for a single unbound solid paint. No creation or deletion.',
    {
      ...scope,
      token: id,
      apply: z.boolean().optional(),
      updates: z
        .array(
          z.strictObject({
            nodeId,
            x: z.number().optional(),
            y: z.number().optional(),
            name: z.string().optional(),
            visible: z.boolean().optional(),
            opacity: z.number().min(0).max(1).optional(),
            characters: z.string().optional(),
            fillHex: z
              .string()
              .regex(/^#[a-fA-F0-9]{6}$/)
              .optional(),
          }),
        )
        .min(1)
        .max(200),
    },
  ),
  design_audit: entry(
    'Geometry hints only. Check visible sibling overlaps, frame overflow, alignment, spacing, text contrast and possible connector crossings. Never edits.',
    { ...scope, checks: z.array(z.enum(checks)).min(1).optional(), limit },
  ),
  design_validate_batch: entry(
    'Check batch argument schemas, destructive ops and resize geometry without writing. Plugin-only checks still run at apply time.',
    {
      ops: z
        .array(z.strictObject({ tool: id, params: z.record(z.string(), z.unknown()).optional() }))
        .min(1),
    },
  ),
  design_stats: entry(
    'Local Design metrics per tool and recent failure categories. No design content.',
    {
      hours: z.number().int().min(1).max(8760).optional(),
    },
  ),
};

export const designSpecs: ToolSpec[] = Object.entries(extras).map(([name, e]) => ({
  name,
  description: e.description,
  inputSchema: e.schema,
  kind: name === 'design_patch' ? 'write' : 'local',
}));
