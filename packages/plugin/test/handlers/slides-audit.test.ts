import assert from 'node:assert/strict';

import { it } from 'vitest';

import { createSlidesAuditHandler } from '../../src/handlers/slides-audit.js';

type PaintInput = {
  type: string;
  visible?: boolean;
  opacity?: number;
  blendMode?: string;
  color?: { r: number; g: number; b: number };
  gradientStops?: unknown[];
};

const solidPaint = (r: number, g: number, b: number, opacity = 1): PaintInput => ({
  type: 'SOLID',
  visible: true,
  opacity,
  color: { r, g, b },
});

const makeSlide = (
  id: string,
  children: unknown[] = [],
  overrides: Record<string, unknown> = {},
) => ({
  type: 'SLIDE',
  id,
  name: id,
  visible: true,
  opacity: 1,
  rotation: 0,
  x: 0,
  y: 0,
  width: 1920,
  height: 1080,
  isSkippedSlide: false,
  fills: [solidPaint(1, 1, 1)],
  strokes: [],
  effects: [],
  children,
  ...overrides,
});

const makeRect = (id: string, overrides: Record<string, unknown> = {}) => ({
  type: 'RECTANGLE',
  id,
  name: id,
  visible: true,
  opacity: 1,
  rotation: 0,
  x: 100,
  y: 100,
  width: 200,
  height: 120,
  fills: [solidPaint(0.2, 0.3, 0.8)],
  strokes: [],
  effects: [],
  ...overrides,
});

const makeText = (
  id: string,
  characters = 'Sample text',
  overrides: Record<string, unknown> = {},
) => ({
  type: 'TEXT',
  id,
  name: id,
  visible: true,
  opacity: 1,
  rotation: 0,
  x: 100,
  y: 100,
  width: 400,
  height: 48,
  characters,
  fontSize: 16,
  fills: [solidPaint(0.08, 0.08, 0.08)],
  strokes: [],
  effects: [],
  ...overrides,
});

const makeApi = (rows: unknown[][], editorType: string = 'slides') =>
  ({
    editorType,
    currentPage: {
      id: 'page1',
      children: [
        {
          type: 'SLIDE_GRID',
          id: 'grid1',
          children: rows.map((slides, r) => ({
            type: 'SLIDE_ROW',
            id: 'row' + r,
            name: 'Row ' + r,
            children: slides,
          })),
        },
      ],
    },
  }) as unknown as typeof figma;

it('rejects non-slides editor, invalid slide tree, and invalid inputs', () => {
  const wrongEditor = createSlidesAuditHandler(makeApi([[makeSlide('s1')]], 'figma'));
  assert.throws(() => wrongEditor({}), /WRONG_EDITOR/);

  const noGrid = createSlidesAuditHandler({
    editorType: 'slides',
    currentPage: { id: 'p1', children: [] },
  } as unknown as typeof figma);
  assert.throws(() => noGrid({}), /NO_SLIDE_GRID/);

  const badRow = createSlidesAuditHandler({
    editorType: 'slides',
    currentPage: {
      id: 'p1',
      children: [{ type: 'SLIDE_GRID', id: 'g', children: [{ type: 'FRAME' }] }],
    },
  } as unknown as typeof figma);
  assert.throws(() => badRow({}), /INVALID_ROW/);

  const dupSlide = createSlidesAuditHandler(makeApi([[makeSlide('s1'), makeSlide('s1')]]));
  assert.throws(() => dupSlide({}), /INVALID_SLIDE/);

  const audit = createSlidesAuditHandler(makeApi([[makeSlide('s1', [makeText('t1')])]]));
  assert.throws(() => audit({ limit: 51 }), /INVALID_LIMIT/);
  assert.throws(() => audit({ limit: 0 }), /INVALID_LIMIT/);
  assert.throws(() => audit({ offset: -1 }), /INVALID_OFFSET/);
  assert.throws(() => audit({ offset: 1.5 }), /INVALID_OFFSET/);
  assert.throws(() => audit({ includeSkipped: 'yes' }), /INVALID_INCLUDE_SKIPPED/);
  assert.throws(() => audit({ checks: [] }), /INVALID_CHECKS/);
  assert.throws(() => audit({ checks: ['bogus'] }), /INVALID_CHECK/);
  assert.throws(() => audit({ ids: [] }), /INVALID_IDS/);
  assert.throws(
    () => audit({ ids: Array.from({ length: 101 }, (_, i) => 's' + i) }),
    /INVALID_IDS/,
  );
  assert.throws(() => audit({ ids: ['s1', 's1'] }), /INVALID_IDS/);
  assert.throws(() => audit({ ids: ['missing'] }), /UNKNOWN_SLIDE/);
});

it('paginates eligible slides, respects includeSkipped, and filters ids in tree order', () => {
  const s1 = makeSlide('s1', [makeText('t1')]);
  const s2 = makeSlide('s2', [makeText('t2')], { isSkippedSlide: true });
  const s3 = makeSlide('s3', []);
  const s4 = makeSlide('s4', []);
  const s5 = makeSlide('s5', [makeText('t5')]);
  const audit = createSlidesAuditHandler(
    makeApi([
      [s1, s2, s3],
      [s4, s5],
    ]),
  );

  const p1 = audit({ offset: 0, limit: 2 });
  assert.equal(p1.total, 4);
  assert.equal(p1.scanned, 2);
  assert.equal(p1.nextOffset, 2);
  assert.deepEqual(
    p1.issues.map(i => i.slideId),
    ['s3'],
  );

  const p2 = audit({ offset: 2, limit: 2 });
  assert.equal(p2.total, 4);
  assert.equal(p2.scanned, 2);
  assert.equal(p2.nextOffset, null);
  assert.deepEqual(
    p2.issues.map(i => i.slideId),
    ['s4'],
  );

  const withSkipped = audit({ includeSkipped: true, limit: 10 });
  assert.equal(withSkipped.total, 5);
  assert.equal(withSkipped.scanned, 5);
  assert.equal(withSkipped.nextOffset, null);

  const filtered = audit({ ids: ['s4', 's2', 's1'], includeSkipped: false });
  assert.equal(filtered.total, 2);
  assert.equal(filtered.scanned, 2);
  assert.deepEqual(filtered.reviewIds, ['s4']);

  const filteredSkipped = audit({ ids: ['s4', 's2', 's1'], includeSkipped: true });
  assert.equal(filteredSkipped.total, 3);
  assert.equal(filteredSkipped.scanned, 3);
});

it('detects empty slides, overflow, low contrast, and overlap with accurate severities', () => {
  const emptySlide = makeSlide('empty1', []);
  const hiddenOnlySlide = makeSlide('empty2', [
    makeRect('h1', { visible: false }),
    makeText('h2', 'Invisible', { opacity: 0 }),
    {
      type: 'FRAME',
      id: 'emptyFrame',
      visible: true,
      opacity: 1,
      rotation: 0,
      x: 0,
      y: 0,
      width: 200,
      height: 200,
      fills: [],
      strokes: [],
      effects: [],
      children: [],
    },
  ]);

  const overflowSlide = makeSlide('over1', [
    makeRect('outSlide', { x: 1800, y: 100, width: 200, height: 100 }),
    {
      type: 'FRAME',
      id: 'cardFrame',
      visible: true,
      opacity: 1,
      rotation: 0,
      x: 100,
      y: 100,
      width: 400,
      height: 200,
      clipsContent: true,
      fills: [solidPaint(1, 1, 1)],
      strokes: [],
      effects: [],
      children: [
        makeText('outText', 'Clipped text', { x: 20, y: 20, width: 420, height: 40 }),
        makeRect('outRect', { x: 350, y: 20, width: 100, height: 60 }),
      ],
    },
  ]);

  const contrastSlide = makeSlide('contrast1', [
    makeText('badLow', 'Hard to read', {
      x: 100,
      y: 100,
      fills: [solidPaint(0.85, 0.85, 0.85)],
      fontSize: 16,
    }),
    makeText('midNormal', 'Medium contrast normal', {
      x: 100,
      y: 220,
      fills: [solidPaint(0.53, 0.53, 0.53)],
      fontSize: 16,
    }),
    makeText('midLargeOk', 'Large text passes 3.0', {
      x: 100,
      y: 340,
      fills: [solidPaint(0.53, 0.53, 0.53)],
      fontSize: 24,
    }),
  ]);

  const overlapSlide = makeSlide('overlap1', [
    makeText('tA', 'First line', { x: 100, y: 100, width: 300, height: 50 }),
    makeText('tB', 'Second line', { x: 200, y: 120, width: 300, height: 50 }),
    makeRect('rA', { x: 700, y: 100, width: 200, height: 100 }),
    makeRect('rB', { x: 850, y: 150, width: 200, height: 100 }),
  ]);

  const audit = createSlidesAuditHandler(
    makeApi([[emptySlide, hiddenOnlySlide, overflowSlide, contrastSlide, overlapSlide]]),
  );
  const res = audit({ limit: 10 });

  assert.equal(res.truncated, false);
  assert.deepEqual(res.reviewIds, ['empty1', 'empty2', 'over1', 'contrast1', 'overlap1']);

  const emptyIssues = res.issues.filter(i => i.check === 'empty');
  assert.equal(emptyIssues.length, 2);
  assert.equal(emptyIssues[0]!.severity, 'medium');
  assert.equal(emptyIssues[0]!.status, 'issue');

  const slideOver = res.issues.find(i => i.check === 'overflow' && i.nodeIds.includes('outSlide'));
  assert.ok(slideOver);
  assert.equal(slideOver.severity, 'high');
  assert.equal(slideOver.status, 'issue');
  assert.equal(slideOver.value, 80);

  const frameTextOver = res.issues.find(
    i => i.check === 'overflow' && i.nodeIds.includes('outText'),
  );
  assert.ok(frameTextOver);
  assert.equal(frameTextOver.severity, 'medium');
  assert.equal(frameTextOver.status, 'issue');

  const frameRectOver = res.issues.find(
    i => i.check === 'overflow' && i.nodeIds.includes('outRect'),
  );
  assert.ok(frameRectOver);
  assert.equal(frameRectOver.severity, 'medium');
  assert.equal(frameRectOver.status, 'potential');

  const contrastHigh = res.issues.find(i => i.check === 'contrast' && i.nodeIds.includes('badLow'));
  assert.ok(contrastHigh);
  assert.equal(contrastHigh.severity, 'high');
  assert.equal(contrastHigh.status, 'issue');
  assert.ok((contrastHigh.value ?? 0) < 3.0);

  const contrastPot = res.issues.find(
    i => i.check === 'contrast' && i.nodeIds.includes('midNormal'),
  );
  assert.ok(contrastPot);
  assert.equal(contrastPot.severity, 'medium');
  assert.equal(contrastPot.status, 'potential');

  assert.equal(
    res.issues.some(i => i.check === 'contrast' && i.nodeIds.includes('midLargeOk')),
    false,
  );

  const textOverlap = res.issues.find(
    i => i.check === 'overlap' && i.nodeIds.includes('tA') && i.nodeIds.includes('tB'),
  );
  assert.ok(textOverlap);
  assert.equal(textOverlap.severity, 'high');
  assert.equal(textOverlap.status, 'issue');
  assert.equal(textOverlap.value, 6000);

  const shapeOverlap = res.issues.find(
    i => i.check === 'overlap' && i.nodeIds.includes('rA') && i.nodeIds.includes('rB'),
  );
  assert.ok(shapeOverlap);
  assert.equal(shapeOverlap.severity, 'medium');
  assert.equal(shapeOverlap.status, 'potential');
  assert.equal(shapeOverlap.value, 2500);
});

it('caps issues at 20, marks truncated, and preserves deduplicated scan-order reviewIds', () => {
  const exact20 = Array.from({ length: 20 }, (_, i) => makeSlide('e' + i, []));
  const exactRes = createSlidesAuditHandler(makeApi([exact20]))({ limit: 50 });
  assert.equal(exactRes.issues.length, 20);
  assert.equal(exactRes.truncated, false);
  assert.equal(exactRes.reviewIds.length, 20);
  assert.equal(exactRes.nextOffset, null);

  const overSlides = [
    makeSlide(
      's1',
      Array.from({ length: 12 }, (_, i) =>
        makeRect('o1_' + i, { x: 1900, y: i * 80, width: 100, height: 50 }),
      ),
    ),
    makeSlide(
      's2',
      Array.from({ length: 12 }, (_, i) =>
        makeRect('o2_' + i, { x: 1900, y: i * 80, width: 100, height: 50 }),
      ),
    ),
    makeSlide('s3', []),
  ];
  const overRes = createSlidesAuditHandler(makeApi([overSlides]))({
    checks: ['empty', 'overflow'],
  });
  assert.equal(overRes.issues.length, 20);
  assert.equal(overRes.truncated, true);
  assert.deepEqual(overRes.reviewIds, ['s1', 's2']);
  assert.equal(overRes.scanned, 1);
  assert.equal(overRes.nextOffset, 1);
  assert.deepEqual(overRes.partialSlides, []);

  const resumeRes = createSlidesAuditHandler(makeApi([overSlides]))({
    offset: overRes.nextOffset!,
    checks: ['empty', 'overflow'],
  });
  assert.equal(resumeRes.scanned, 2);
  assert.equal(resumeRes.nextOffset, null);
  assert.equal(resumeRes.truncated, false);
  assert.equal(resumeRes.issues.length, 13);
  assert.deepEqual(resumeRes.reviewIds, ['s2', 's3']);
});

it('enforces walk and sibling comparison bounds without throwing', () => {
  const manyKids = Array.from({ length: 1005 }, (_, i) =>
    makeRect('n' + i, { x: (i % 10) * 120, y: Math.floor(i / 10) * 10, width: 50, height: 5 }),
  );
  const walkRes = createSlidesAuditHandler(makeApi([[makeSlide('big', manyKids)]]))({
    checks: ['overflow'],
  });
  assert.equal(walkRes.truncated, true);
  assert.equal(walkRes.partialSlides.length, 1);
  assert.equal(walkRes.partialSlides[0]!.slideId, 'big');
  assert.equal(walkRes.nextOffset, null);

  const manySibs = Array.from({ length: 120 }, (_, i) =>
    makeRect('sib' + i, { x: (i % 20) * 90, y: Math.floor(i / 20) * 150, width: 40, height: 40 }),
  );
  const cmpRes = createSlidesAuditHandler(makeApi([[makeSlide('dense', manySibs)]]))({
    checks: ['overlap'],
  });
  assert.equal(cmpRes.truncated, true);
  assert.equal(cmpRes.issues.length, 0);
  assert.equal(cmpRes.partialSlides.length, 1);
  assert.equal(cmpRes.partialSlides[0]!.slideId, 'dense');
  assert.equal(cmpRes.nextOffset, null);
});

it('avoids false positives on backgrounds, groups, dividers, and unsupported paints or rotations', () => {
  const safeSlide = makeSlide('safe1', [
    makeRect('bgFull', {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      fills: [solidPaint(0.06, 0.09, 0.16)],
    }),
    makeRect('cardBg', {
      x: 80,
      y: 80,
      width: 600,
      height: 300,
      fills: [solidPaint(0.1, 0.15, 0.25)],
    }),
    makeText('cardTitle', 'Readable on card', {
      x: 110,
      y: 110,
      width: 400,
      height: 48,
      fills: [solidPaint(1, 1, 1)],
    }),
    {
      type: 'LINE',
      id: 'divider1',
      visible: true,
      opacity: 1,
      rotation: 0,
      x: 80,
      y: 120,
      width: 600,
      height: 0,
      strokes: [solidPaint(0.5, 0.5, 0.5)],
    },
    {
      type: 'GROUP',
      id: 'grp1',
      visible: true,
      opacity: 1,
      rotation: 0,
      x: 100,
      y: 450,
      width: 150,
      height: 60,
      children: [
        makeText('grpChild', 'Group child in slide space', {
          x: 200,
          y: 460,
          width: 400,
          height: 40,
          fills: [solidPaint(1, 1, 1)],
        }),
      ],
    },
    {
      type: 'FRAME',
      id: 'semiOverlay',
      visible: true,
      opacity: 1,
      rotation: 0,
      x: 800,
      y: 100,
      width: 500,
      height: 200,
      fills: [solidPaint(0, 0, 0, 0.85)],
      strokes: [],
      effects: [],
      children: [
        makeText('semiChild', 'Readable over composited fill', {
          x: 20,
          y: 20,
          width: 300,
          height: 40,
          fills: [solidPaint(1, 1, 1)],
        }),
      ],
    },
  ]);

  const unsupportedSlide = makeSlide(
    'unsup1',
    [
      makeText('gradText', 'Text over gradient', {
        x: 100,
        y: 100,
        fills: [solidPaint(1, 1, 1)],
      }),
      makeRect('rotRect', { x: 400, y: 100, width: 200, height: 100, rotation: 25 }),
      makeText('mixedText', 'Mixed text', {
        x: 100,
        y: 250,
        fills: Symbol('mixed'),
      }),
      makeText('alphaText', 'Alpha text', {
        x: 100,
        y: 350,
        opacity: 0.6,
        fills: [solidPaint(0, 0, 0)],
      }),
    ],
    {
      fills: [{ type: 'GRADIENT_LINEAR', visible: true, opacity: 1, gradientStops: [] }],
    },
  );

  const noBgSlide = makeSlide(
    'unsup2',
    [
      makeText('unknownBgText', 'Unknown backdrop', {
        x: 100,
        y: 100,
        fills: [solidPaint(1, 1, 1)],
      }),
    ],
    { fills: [] },
  );

  const audit = createSlidesAuditHandler(makeApi([[safeSlide, unsupportedSlide, noBgSlide]]));
  const res = audit({ limit: 10 });

  assert.equal(res.issues.length, 0);
  assert.deepEqual(res.reviewIds, []);
  assert.ok(res.unsupportedCount >= 5);
  assert.ok(res.unsupported.some(u => u.nodeIds.includes('rotRect') && u.check === 'overflow'));
  assert.ok(res.unsupported.some(u => u.nodeIds.includes('rotRect') && u.check === 'overlap'));
  assert.ok(res.unsupported.some(u => u.nodeIds.includes('gradText') && u.check === 'contrast'));
  assert.ok(res.unsupported.some(u => u.nodeIds.includes('mixedText') && u.check === 'contrast'));
  assert.ok(res.unsupported.some(u => u.nodeIds.includes('alphaText') && u.check === 'contrast'));
  assert.ok(
    res.unsupported.some(u => u.nodeIds.includes('unknownBgText') && u.check === 'contrast'),
  );
});

it('paginates 30 empty slides across pages with accurate scanned count and no gaps', () => {
  const empties = Array.from({ length: 30 }, (_, i) => makeSlide('e' + i, []));
  const audit = createSlidesAuditHandler(makeApi([empties.slice(0, 15), empties.slice(15)]));

  const p1 = audit({ offset: 0, limit: 30, checks: ['empty'] });
  assert.equal(p1.total, 30);
  assert.equal(p1.scanned, 20);
  assert.equal(p1.issues.length, 20);
  assert.equal(p1.truncated, true);
  assert.equal(p1.nextOffset, 20);
  assert.deepEqual(p1.partialSlides, []);
  assert.deepEqual(
    p1.issues.map(i => i.slideId),
    Array.from({ length: 20 }, (_, i) => 'e' + i),
  );

  const p2 = audit({ offset: p1.nextOffset!, limit: 30, checks: ['empty'] });
  assert.equal(p2.total, 30);
  assert.equal(p2.scanned, 10);
  assert.equal(p2.issues.length, 10);
  assert.equal(p2.truncated, false);
  assert.equal(p2.nextOffset, null);
  assert.deepEqual(p2.partialSlides, []);
  assert.deepEqual(
    p2.issues.map(i => i.slideId),
    Array.from({ length: 10 }, (_, i) => 'e' + (20 + i)),
  );

  const interleaved = [
    ...Array.from({ length: 20 }, (_, i) => makeSlide('m' + i, [])),
    makeSlide('clean20', [makeText('ok20', 'Clean')]),
    makeSlide('m21', []),
  ];
  const interAudit = createSlidesAuditHandler(makeApi([interleaved]));
  const ip1 = interAudit({ offset: 0, limit: 30, checks: ['empty'] });
  assert.equal(ip1.scanned, 21);
  assert.equal(ip1.nextOffset, 21);
  assert.equal(ip1.truncated, true);
  assert.deepEqual(ip1.partialSlides, []);

  const ip2 = interAudit({ offset: ip1.nextOffset!, limit: 30, checks: ['empty'] });
  assert.equal(ip2.scanned, 1);
  assert.equal(ip2.nextOffset, null);
  assert.equal(ip2.truncated, false);
  assert.deepEqual(
    ip2.issues.map(i => i.slideId),
    ['m21'],
  );

  const allCleanAfter20 = [
    ...Array.from({ length: 20 }, (_, i) => makeSlide('a' + i, [])),
    ...Array.from({ length: 10 }, (_, i) => makeSlide('ok' + i, [makeText('t' + i, 'Ok')])),
  ];
  const exactCleanRes = createSlidesAuditHandler(makeApi([allCleanAfter20]))({
    offset: 0,
    limit: 30,
    checks: ['empty'],
  });
  assert.equal(exactCleanRes.scanned, 30);
  assert.equal(exactCleanRes.issues.length, 20);
  assert.equal(exactCleanRes.truncated, false);
  assert.equal(exactCleanRes.nextOffset, null);
});

it('reports a single slide exceeding the issue cap as partial and advances the cursor', () => {
  const singleOverflow = makeSlide(
    'bigOver',
    Array.from({ length: 25 }, (_, i) =>
      makeRect('r' + i, { x: 1900, y: i * 30, width: 100, height: 20 }),
    ),
  );
  const tail = makeSlide('tail', []);

  const onlyAudit = createSlidesAuditHandler(makeApi([[singleOverflow]]));
  const onlyRes = onlyAudit({ offset: 0, limit: 10, checks: ['overflow'] });
  assert.equal(onlyRes.total, 1);
  assert.equal(onlyRes.scanned, 1);
  assert.equal(onlyRes.issues.length, 20);
  assert.equal(onlyRes.truncated, true);
  assert.equal(onlyRes.nextOffset, null);
  assert.equal(onlyRes.partialSlides.length, 1);
  assert.equal(onlyRes.partialSlides[0]!.slideId, 'bigOver');

  const multiAudit = createSlidesAuditHandler(makeApi([[singleOverflow, tail]]));
  const p1 = multiAudit({ offset: 0, limit: 10, checks: ['empty', 'overflow'] });
  assert.equal(p1.total, 2);
  assert.equal(p1.scanned, 1);
  assert.equal(p1.issues.length, 20);
  assert.equal(p1.truncated, true);
  assert.equal(p1.nextOffset, 1);
  assert.equal(p1.partialSlides.length, 1);
  assert.equal(p1.partialSlides[0]!.slideId, 'bigOver');

  const p2 = multiAudit({ offset: p1.nextOffset!, limit: 10, checks: ['empty', 'overflow'] });
  assert.equal(p2.total, 2);
  assert.equal(p2.scanned, 1);
  assert.equal(p2.issues.length, 1);
  assert.equal(p2.issues[0]!.slideId, 'tail');
  assert.equal(p2.truncated, false);
  assert.equal(p2.nextOffset, null);
  assert.deepEqual(p2.partialSlides, []);
});

it('handles skipped slides, no gaps across mixed decks, and final-page termination', () => {
  const mixed = [
    makeSlide(
      's0',
      Array.from({ length: 12 }, (_, i) =>
        makeRect('a' + i, { x: 1900, y: i * 30, width: 100, height: 20 }),
      ),
    ),
    makeSlide('skip1', [], { isSkippedSlide: true }),
    makeSlide(
      's1',
      Array.from({ length: 25 }, (_, i) =>
        makeRect('b' + i, { x: 1900, y: i * 30, width: 100, height: 20 }),
      ),
    ),
    makeSlide('s2', [makeText('ok', 'Valid')]),
    makeSlide('skip2', [], { isSkippedSlide: true }),
    makeSlide('s3', []),
  ];
  const audit = createSlidesAuditHandler(makeApi([mixed.slice(0, 3), mixed.slice(3)]));

  const pages: ReturnType<typeof audit>[] = [];
  let cursor: number | null = 0;
  let guard = 0;
  while (cursor !== null) {
    assert.ok(guard++ < 10, 'cursor loop guard exceeded');
    const prev: number = cursor;
    const res = audit({
      offset: cursor,
      limit: 10,
      includeSkipped: false,
      checks: ['empty', 'overflow'],
    });
    pages.push(res);
    if (res.nextOffset !== null) assert.ok(res.nextOffset > prev);
    cursor = res.nextOffset;
  }

  assert.equal(pages.length, 3);
  assert.equal(pages[0]!.scanned, 1);
  assert.equal(pages[0]!.nextOffset, 1);
  assert.deepEqual(pages[0]!.partialSlides, []);
  assert.equal(pages[1]!.scanned, 1);
  assert.equal(pages[1]!.nextOffset, 2);
  assert.equal(pages[1]!.partialSlides.length, 1);
  assert.equal(pages[1]!.partialSlides[0]!.slideId, 's1');
  assert.equal(pages[2]!.scanned, 2);
  assert.equal(pages[2]!.nextOffset, null);
  assert.equal(pages[2]!.truncated, false);
  assert.deepEqual(
    pages[2]!.issues.map(i => i.slideId),
    ['s3'],
  );

  const totalScanned = pages.reduce((acc, p) => acc + p.scanned, 0);
  assert.equal(totalScanned, 4);

  const skippedIncluded = audit({ offset: 0, limit: 50, includeSkipped: true, checks: ['empty'] });
  assert.equal(skippedIncluded.total, 6);
  assert.equal(skippedIncluded.scanned, 6);
  assert.equal(skippedIncluded.nextOffset, null);
  assert.deepEqual(
    skippedIncluded.issues.map(i => i.slideId),
    ['skip1', 'skip2', 's3'],
  );

  const pastEnd = audit({ offset: 10, limit: 10 });
  assert.equal(pastEnd.total, 4);
  assert.equal(pastEnd.scanned, 0);
  assert.equal(pastEnd.nextOffset, null);
  assert.equal(pastEnd.truncated, false);
  assert.deepEqual(pastEnd.issues, []);
  assert.deepEqual(pastEnd.partialSlides, []);
});

it('never enters an infinite cursor loop across single-slide caps and interleaved clean slides', () => {
  const deck = [
    makeSlide('c0', [makeText('t0', 'Clean')]),
    makeSlide(
      'big1',
      Array.from({ length: 24 }, (_, i) =>
        makeRect('x' + i, { x: 1900, y: i * 20, width: 100, height: 10 }),
      ),
    ),
    makeSlide('c1', [makeText('t1', 'Clean')]),
    makeSlide(
      'big2',
      Array.from({ length: 24 }, (_, i) =>
        makeRect('y' + i, { x: 1900, y: i * 20, width: 100, height: 10 }),
      ),
    ),
    makeSlide('c2', []),
  ];
  const audit = createSlidesAuditHandler(makeApi([deck]));

  const seenPartials: string[] = [];
  const seenReviews = new Set<string>();
  let cursor: number | null = 0;
  let steps = 0;
  let totalScanned = 0;

  while (cursor !== null) {
    assert.ok(steps++ <= deck.length, 'infinite cursor loop detected');
    const prev: number = cursor;
    const res = audit({ offset: cursor, limit: 5, checks: ['empty', 'overflow'] });
    totalScanned += res.scanned;
    for (const id of res.reviewIds) seenReviews.add(id);
    for (const p of res.partialSlides) seenPartials.push(p.slideId);
    if (res.nextOffset !== null) {
      assert.ok(res.nextOffset > prev);
    }
    cursor = res.nextOffset;
  }

  assert.equal(totalScanned, deck.length);
  assert.deepEqual(seenPartials, ['big1', 'big2']);
  assert.deepEqual([...seenReviews], ['big1', 'big2', 'c2']);
});

it('never mutates slides or calls exportAsync or flatten', () => {
  let forbiddenCalls = 0;
  const guard = () => {
    forbiddenCalls++;
    throw new Error('FORBIDDEN_CALL');
  };
  const slide = makeSlide('s1', [
    makeText('t1', 'Hello', { x: 20, y: 20, exportAsync: guard }),
    makeRect('r1', { x: 40, y: 120, exportAsync: guard }),
  ]);
  Object.assign(slide, { exportAsync: guard });
  const before = JSON.stringify(slide);
  const api = makeApi([[slide]]);
  Object.assign(api, { flatten: guard });
  const audit = createSlidesAuditHandler(api);
  const res = audit({});
  assert.equal(forbiddenCalls, 0);
  assert.equal(JSON.stringify(slide), before);
  assert.equal(res.scanned, 1);
});
