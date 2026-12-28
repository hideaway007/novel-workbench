// 章节顺序与章名、节拍的权限不同。普通改稿可改名，已绑定细纲不能覆盖节拍。
export function chapterPlanLocks(status: string, published: boolean, bound: boolean) {
  const titleLocked = published || ['finalized', 'facts_review', 'committed'].includes(status);
  const beatLocked = titleLocked || bound || !['planned', 'in_review'].includes(status);
  return { titleLocked, beatLocked };
}

export function planTextConflict(
  current: { status: string; published_at: unknown; confirmed_outline_id: unknown; title: string; beat: string },
  change: { title?: string; beat?: string },
) {
  const { titleLocked, beatLocked } = chapterPlanLocks(current.status, !!current.published_at, !!current.confirmed_outline_id);
  if (titleLocked && ((change.title !== undefined && change.title !== current.title)
    || (change.beat !== undefined && change.beat !== current.beat))) {
    return current.published_at ? '本章已发布，章名和节拍已锁定。' : '本章已定稿，章名和节拍已锁定。';
  }
  if (beatLocked && change.beat !== undefined && change.beat !== current.beat) {
    return '本章已进入细纲阶段，不能修改节拍。';
  }
  return '';
}
