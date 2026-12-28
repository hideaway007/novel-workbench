// 写作助手的多章候选与转存时的自动拆章共用同一套标题识别规则。
const chapter=/^(?:#{1,6}\s*)?(?:第\s*[0-9０-９零一二三四五六七八九十百千万两〇廿卅壹贰叁肆伍陆柒捌玖拾]+\s*[章节回话集幕篇]|Chapter\s+[0-9ivxlcdm]+\b|序章|序言|序幕|前言|楔子|终章|尾声|后记|番外(?:篇)?)(?=$|[^，。！？；、“”])(.{0,110})$/iu;
// 交稿标题由 withNumber 生成。只识别整行的交稿格式，保留标题内的标点和正文中的草稿字样。
export const handoffHeading=/^(?:#{1,6}\s+)?(?:【草稿 · 待确认】)?(第 [0-9]+ 章)(?:　(.{1,350}))?$/u;

export function isChapterHeading(label:string):boolean {
  return handoffHeading.test(label)||(label.length<=145&&chapter.test(label));
}
