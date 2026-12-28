import { AppError } from '../errors.js';

function malformed(): never {
  throw new AppError('VALIDATION', '无法读取 WAV 音轨时长。请重新选择视频并提取完整的音轨。');
}

/** 记录实际采样的时长，按秒向上取整。排除文件头、附加信息块和对齐字节。 */
export function wavSeconds(bytes: Buffer): number {
  const tag = (offset: number) => bytes.toString('latin1', offset, offset + 4);
  if (bytes.length < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') malformed();
  const end = bytes.readUInt32LE(4) + 8;
  if (end !== bytes.length) malformed();
  let frameBytes = 0;
  let sampleRate = 0;
  let audioBytes = 0;
  let offset = 12;
  while (offset < end) {
    if (offset + 8 > end) malformed();
    const kind = tag(offset);
    const size = bytes.readUInt32LE(offset + 4);
    const pos = offset + 8;
    offset = pos + size + (size & 1);
    if (offset > end) malformed();
    if (kind === 'fmt ') {
      if (size < 16 || frameBytes !== 0) malformed();
      const pcm = bytes.readUInt16LE(pos);
      const channels = bytes.readUInt16LE(pos + 2);
      sampleRate = bytes.readUInt32LE(pos + 4);
      const byteRate = bytes.readUInt32LE(pos + 8);
      frameBytes = bytes.readUInt16LE(pos + 12);
      const bits = bytes.readUInt16LE(pos + 14);
      if ((pcm !== 1 && pcm !== 3) || !sampleRate || !frameBytes ||
          frameBytes !== channels * Math.ceil(bits / 8) || byteRate !== frameBytes * sampleRate) malformed();
    } else if (kind === 'data') {
      if (!frameBytes || size % frameBytes !== 0) malformed();
      audioBytes += size;
    }
  }
  if (!audioBytes) malformed();
  return Math.ceil(audioBytes / (frameBytes * sampleRate));
}
