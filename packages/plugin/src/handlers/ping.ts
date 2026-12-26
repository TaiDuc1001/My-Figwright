import type { SandboxToolHandler } from '../dispatcher.js';

export const createPingHandler =
  (figmaCtx: typeof figma): SandboxToolHandler =>
  () => ({
    apiVersion: figmaCtx.apiVersion,
    editorType: figmaCtx.editorType,
    ...(figmaCtx.editorType === 'slides' ? { slidesReadVersion: 1 } : {}),
    currentPageId: figmaCtx.currentPage.id,
    currentPageName: figmaCtx.currentPage.name,
    fileKey: figmaCtx.fileKey ?? null,
    ts: Date.now(),
  });
