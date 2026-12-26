import { z } from 'zod';

import type { ToolSpec } from './spec.js';

export const slidesAuditTool: ToolSpec = {
  name: 'slides_audit',
  kind: 'read',
  description:
    'Audit Slides for empty, overflow, contrast, or overlap issues. Defaults to limit 10 (max 50) ' +
    'and includeSkipped false; returns up to 20 issues, reviewIds, nextOffset, and truncated. ' +
    'Request thumbnails via get_screenshot on selected reviewIds at low scale, then zoom individual problem slides.',
  inputSchema: z.object({
    ids: z.array(z.string().min(1).max(128)).min(1).max(100).optional(),
    offset: z.number().int().nonnegative().optional(),
    limit: z.number().int().min(1).max(50).optional(),
    includeSkipped: z.boolean().optional(),
    checks: z
      .array(z.enum(['empty', 'overflow', 'contrast', 'overlap']))
      .min(1)
      .max(4)
      .optional(),
  }),
};
