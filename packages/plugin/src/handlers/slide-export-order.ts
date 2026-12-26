export function planSlideExport(
  api: typeof figma,
  offset = 0,
  limit = 40,
): { ids: string[]; skipped: number; total: number; nextOffset: number | null } {
  if (api.editorType !== 'slides') throw new Error('WRONG_EDITOR: open a Slides presentation');
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100
  ) {
    throw new Error('Expected offset >= 0 and limit 1..100');
  }
  const grid = api.currentPage.children.find(n => n.type === 'SLIDE_GRID');
  if (!grid || grid.type !== 'SLIDE_GRID') throw new Error('NO_SLIDE_GRID');

  const seen = new Set<string>();
  const includedIds: string[] = [];
  let skipped = 0;

  for (const row of grid.children) {
    if (row.type !== 'SLIDE_ROW') throw new Error('INVALID_ROW');
    for (const slide of row.children) {
      if (slide.type !== 'SLIDE' || seen.has(slide.id)) throw new Error('INVALID_SLIDE');
      seen.add(slide.id);
      if (slide.isSkippedSlide === true) {
        skipped++;
      } else {
        includedIds.push(slide.id);
      }
    }
  }

  const total = includedIds.length;
  const ids = includedIds.slice(offset, offset + limit);
  const nextOffset = offset + ids.length < total ? offset + ids.length : null;
  return { ids, skipped, total, nextOffset };
}
