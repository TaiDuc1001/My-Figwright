import assert from 'node:assert/strict';

import { it } from 'vitest';

import { planSlideExport } from '../../src/handlers/slide-export-order.js';

interface MockSlide {
  type: string;
  id: string;
  isSkippedSlide: boolean;
}

interface MockRow {
  type: string;
  id: string;
  children: MockSlide[];
}

function makeDeck(
  rows: MockRow[],
  editorType: string = 'slides',
  hasGrid: boolean = true,
): typeof figma {
  return {
    editorType,
    currentPage: {
      id: 'page-1',
      children: hasGrid ? [{ type: 'SLIDE_GRID', id: 'grid-1', children: rows }] : [],
    },
  } as unknown as typeof figma;
}

function makeSlide(id: string, isSkippedSlide = false): MockSlide {
  return { type: 'SLIDE', id, isSkippedSlide };
}

function makeRow(id: string, children: MockSlide[], type = 'SLIDE_ROW'): MockRow {
  return { type, id, children };
}

it('rejects non-slides editor with WRONG_EDITOR', () => {
  const api = makeDeck([], 'figma');
  assert.throws(() => planSlideExport(api), /WRONG_EDITOR: open a Slides presentation/);
});

it('rejects missing slide grid and invalid row types', () => {
  assert.throws(() => planSlideExport(makeDeck([], 'slides', false)), /NO_SLIDE_GRID/);
  assert.throws(() => planSlideExport(makeDeck([makeRow('r0', [], 'FRAME')])), /INVALID_ROW/);
});

it('rejects duplicate slide IDs across rows and invalid slide types', () => {
  const duplicateSameDeck = makeDeck([
    makeRow('r0', [makeSlide('s1'), makeSlide('s2', true)]),
    makeRow('r1', [makeSlide('s2')]),
  ]);
  assert.throws(() => planSlideExport(duplicateSameDeck), /INVALID_SLIDE/);

  const wrongNodeType = makeDeck([
    makeRow('r0', [{ type: 'FRAME', id: 'f1', isSkippedSlide: false }]),
  ]);
  assert.throws(() => planSlideExport(wrongNodeType), /INVALID_SLIDE/);
});

it('handles empty rows before and between populated rows', () => {
  const api = makeDeck([
    makeRow('r0', []),
    makeRow('r1', [makeSlide('s1')]),
    makeRow('r2', []),
    makeRow('r3', [makeSlide('s2'), makeSlide('s3')]),
  ]);
  assert.deepEqual(planSlideExport(api), {
    ids: ['s1', 's2', 's3'],
    skipped: 0,
    total: 3,
    nextOffset: null,
  });
});

it('returns empty ids when all slides are skipped', () => {
  const api = makeDeck([
    makeRow('r0', [makeSlide('s1', true), makeSlide('s2', true)]),
    makeRow('r1', [makeSlide('s3', true)]),
  ]);
  assert.deepEqual(planSlideExport(api), {
    ids: [],
    skipped: 3,
    total: 0,
    nextOffset: null,
  });
});

it('preserves cross-row presentation order and excludes skipped slides before pagination', () => {
  const api = makeDeck([
    makeRow('r0', [makeSlide('s1', true), makeSlide('s2'), makeSlide('s3', true)]),
    makeRow('r1', [makeSlide('s4'), makeSlide('s5', true), makeSlide('s6')]),
    makeRow('r2', [makeSlide('s7'), makeSlide('s8', true), makeSlide('s9')]),
  ]);

  assert.deepEqual(planSlideExport(api, 0, 2), {
    ids: ['s2', 's4'],
    skipped: 4,
    total: 5,
    nextOffset: 2,
  });
  assert.deepEqual(planSlideExport(api, 2, 2), {
    ids: ['s6', 's7'],
    skipped: 4,
    total: 5,
    nextOffset: 4,
  });
  assert.deepEqual(planSlideExport(api, 4, 2), {
    ids: ['s9'],
    skipped: 4,
    total: 5,
    nextOffset: null,
  });
});

it('paginates boundary offsets and validates offset and limit bounds', () => {
  const api = makeDeck([makeRow('r0', [makeSlide('s1'), makeSlide('s2'), makeSlide('s3')])]);

  assert.deepEqual(planSlideExport(api, 0, 3), {
    ids: ['s1', 's2', 's3'],
    skipped: 0,
    total: 3,
    nextOffset: null,
  });
  assert.deepEqual(planSlideExport(api, 3, 10), {
    ids: [],
    skipped: 0,
    total: 3,
    nextOffset: null,
  });

  assert.throws(() => planSlideExport(api, -1, 40), /Expected offset >= 0 and limit 1\.\.100/);
  assert.throws(() => planSlideExport(api, 1.5, 40), /Expected offset >= 0 and limit 1\.\.100/);
  assert.throws(() => planSlideExport(api, 0, 0), /Expected offset >= 0 and limit 1\.\.100/);
  assert.throws(() => planSlideExport(api, 0, 101), /Expected offset >= 0 and limit 1\.\.100/);
  assert.throws(() => planSlideExport(api, 0, 2.5), /Expected offset >= 0 and limit 1\.\.100/);
});
