export type Args = Record<string, any>;
export type Read = (tool: string, args?: Args) => Promise<Args>;
export type Op = { tool: string; params: Args };
export type Target = {
  sessionId: string;
  currentPage: { id: string; name: string };
  fileName: string;
  bound: boolean;
  routed: boolean;
  error?: string;
};

export function target(files: Target[], writing = false) {
  const bound = files.find(f => f.bound);
  if (writing && !bound && files.length > 1)
    throw Error(
      'Multiple Figma files. Call list_files, then use_file({sessionId}) before writing.',
    );
  const f = bound ?? files.find(x => x.routed) ?? (files.length === 1 ? files[0] : undefined);
  if (!f || f.error || !f.currentPage?.id || !f.sessionId)
    throw Error('No verified Figma destination. Check ping and list_files.');
  return f;
}
export const scope = (f: Target) => JSON.stringify([f.sessionId, f.currentPage.id]);

export async function guard(name: string, args: Args, read: Read) {
  const notes: string[] = [];
  if (name === 'get_document' && 'depth' in args)
    throw Error(
      'get_document does not support depth. Use design_tree or get_design_context with a frame nodeId.',
    );
  if (name === 'get_design_context' || name === 'get_local_components') {
    if (!args.nodeId) {
      const sel = await read('get_selection');
      if (!sel.nodes?.length)
        throw Error('Selection empty. Use design_page_summary and pass a specific frame nodeId.');
    } else if (name === 'get_design_context') {
      const m = await read('get_metadata');
      if (m.currentPage?.id === args.nodeId || m.pages?.some((p: Args) => p.id === args.nodeId))
        throw Error(
          'PAGE is not a layer. Use design_page_summary, then get_design_context with the frame ID.',
        );
    }
  }
  const batch = name === 'batch';
  const ops: Op[] = batch ? args.ops : [{ tool: name, params: args }];
  if (!Array.isArray(ops) || !ops.length) throw Error('Expected non-empty ops array.');
  const checkIds = new Set<string>();
  for (const [i, o] of ops.entries()) {
    if (!o || typeof o.tool !== 'string') throw Error('Invalid operation ' + i);
    if (
      batch &&
      /^(delete_.*|ungroup_nodes|detach_instance|remove_animation_style|batch)$/.test(o.tool)
    )
      throw Error(
        'ops[' +
          i +
          '] ' +
          o.tool +
          ' is not reversible in batch. Verify the new result before separate cleanup.',
      );
    if (o.tool !== 'resize_nodes') continue;
    const p = o.params;
    if (
      !p ||
      !Array.isArray(p.nodeIds) ||
      !p.nodeIds.length ||
      !Number.isFinite(p.width) ||
      p.width < 0.01 ||
      !Number.isFinite(p.height) ||
      p.height < 0
    )
      throw Error('Invalid resize_nodes at ' + i + '. Check IDs, width >= 0.01 and height >= 0.');
    if (p.height < 0.01)
      for (const id of p.nodeIds) {
        if (typeof id !== 'string') throw Error('Expected string nodeId');
        if (/^\$\d+$/.test(id)) {
          const ref = Number(id.slice(1));
          if (ref >= i || !['create_vector', 'create_connector'].includes(ops[ref]?.tool ?? ''))
            throw Error(
              'Unresolved zero-height reference ' +
                id +
                '. Set height >= 0.01 or verify LINE separately.',
            );
        } else checkIds.add(id);
      }
  }
  const ids = [...checkIds];
  const info = ids.length ? (await read('get_nodes_info', { nodeIds: ids })).nodes : [];
  const types = new Map(ids.map((id, i) => [id, info?.[i]?.type]));
  let changed = false;
  const result = ops.map((o, i) => {
    if (o.tool !== 'resize_nodes' || o.params.height >= 0.01) return o;
    const ts = o.params.nodeIds.map((id: string) =>
      id.startsWith('$')
        ? ops[Number(id.slice(1))]!.tool === 'create_vector'
          ? 'VECTOR'
          : 'CONNECTOR'
        : types.get(id),
    );
    if (ts.every((t: string) => t === 'LINE')) return o;
    if (!ts.every((t: string) => t === 'VECTOR'))
      throw Error(
        'ops[' + i + '] needs height >= 0.01. Confirm node types and split mixed selections.',
      );
    changed = true;
    notes.push('resize_nodes [' + i + '] VECTOR height adjusted to 0.01 px');
    return Object.assign({}, o, { params: Object.assign({}, o.params, { height: 0.01 }) });
  });
  return { args: changed ? (batch ? { ...args, ops: result } : result[0]!.params) : args, notes };
}
