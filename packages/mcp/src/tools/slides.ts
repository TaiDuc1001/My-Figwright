import { SlideEditSchema, SlideDeleteSchema, SlideViewSchema } from '@figwright/shared';

import type { ToolSpec } from './spec.js';

export const slidesEditTool: ToolSpec = {
  name: 'slides_edit',
  kind: 'write',
  inputSchema: SlideEditSchema,
  description:
    'Manage Slides in one ordered batch. Read revision with slides_read first. Zero-based row and col, move uses final index. create/duplicate accept key for later $key references. addRow appends. reorder must list every slide once across existing rows. preview validates without writing. After a timeout read operationId via slides_read before any new write.',
};
export const slidesDeleteTool: ToolSpec = {
  name: 'slides_delete',
  kind: 'write',
  destructive: true,
  inputSchema: SlideDeleteSchema,
  description:
    'Preview deletion of exact slide IDs from slides_read. Set apply=true only for requested deletions. Cannot roll back IDs. Use a fresh operationId for apply.',
};
export const slidesViewTool: ToolSpec = {
  name: 'slides_view',
  kind: 'write',
  inputSchema: SlideViewSchema,
  description:
    'Switch a Slides deck to grid or single-slide view, optionally focusing the slide ID in single-slide mode. Use the latest slides_read revision.',
};
