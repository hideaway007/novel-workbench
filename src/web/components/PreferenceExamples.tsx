function EditPair({ sample }: { sample: unknown }) {
  if (typeof sample === 'string') return <p className="wa-pre">{sample}</p>;
  if (!sample || typeof sample !== 'object') return null;
  const { seq, before, after } = sample as { seq?: unknown; before?: unknown; after?: unknown };
  if (typeof before !== 'string' && typeof after !== 'string') return null;

  return <div className="my-2 space-y-1">
    {typeof seq === 'number' && seq > 0 && <small>第 {seq} 章</small>}
    <p className="wa-pre"><strong>修改前　</strong>{typeof before === 'string' ? before || '（新增内容）' : '未记录'}</p>
    <p className="wa-pre"><strong>修改后　</strong>{typeof after === 'string' ? after || '（已删除）' : '未记录'}</p>
  </div>;
}

export function PreferenceExamples({ samples }: { samples?: unknown[] }) {
  if (!Array.isArray(samples) || !samples.length) return null;
  return <details className="min-w-0">
    <summary className="cursor-pointer">改稿例子</summary>
    {samples.slice(0,8).map((sample,i) => <EditPair sample={sample} key={i}/>)}
  </details>;
}
