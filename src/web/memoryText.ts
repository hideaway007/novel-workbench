// 账本和核对规则依赖原始枚举，只在展示时翻译。
const attributes = new Map(Object.entries({
  alive: '生死', realm: '境界', injury: '伤病', condition: '临时状态', location: '所在地',
  holder: '持有者', item_state: '物品状态', skill: '技能', identity: '公开身份', faction: '所属势力',
  goal: '当前目标', appearance: '外貌特征', age: '年龄', amount: '数量',
}));

export function stateLabel(s: { attribute: string; attributeLabel: string }) {
  if (s.attributeLabel && s.attributeLabel !== s.attribute) return s.attributeLabel;
  return attributes.get(s.attribute) ?? s.attribute;
}

export function stateValue(s: { attribute: string; value: string }) {
  if (s.attribute === 'alive') {
    switch (s.value.trim().toLowerCase()) {
      case 'alive': return '在世';
      case 'dead': return '已故';
      case 'unknown': return '生死未明';
    }
  }
  return s.value;
}

export function sourceChapter(seq: number) {
  return seq === 0 ? '开书设定' : `第 ${seq} 章`;
}

// 写手视角可能已包含来源前缀。只去除与当前来源相同的前缀，保留正文和其他章节引用。
export function eventText(seq: number, summary: string, truthLabel?: string) {
  const prefix = seq === 0 ? /^开书设定(?=\s|[·：:\[]|$)/ : /^第\s*(\d+)\s*章(?=\s|[·：:\[]|$)/;
  let text = summary.trim();
  const match = prefix.exec(text);
  if (match && (!seq || Number(match[1]) === seq)) {
    text = text.slice(match[0].length).replace(/^\s*[·：:]?\s*/, '');
  }
  if (truthLabel && text.startsWith(`[${truthLabel}]`)) {
    text = text.slice(truthLabel.length + 2).trimStart();
  }
  return text;
}

export function timelineReference(event: { seq: number; summary: string }) {
  return [sourceChapter(event.seq), eventText(event.seq, event.summary)].filter(Boolean).join(' · ');
}
