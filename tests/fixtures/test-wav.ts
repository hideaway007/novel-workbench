/** 指定采样帧数的 16-bit PCM 静音。可在格式与数据之间插入含对齐字节的元数据。 */
export function silentWave(frames: number, sampleRate = 16000, channels = 1, withMetadata = false) {
  const frame = channels * 2;
  const data = withMetadata ? 48 : 36;
  const bytes = Buffer.alloc(data + 8 + frames * frame);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(channels, 22);
  bytes.writeUInt32LE(sampleRate, 24);
  bytes.writeUInt32LE(sampleRate * frame, 28);
  bytes.writeUInt16LE(frame, 32);
  bytes.writeUInt16LE(16, 34);
  if (withMetadata) {
    bytes.write('JUNK', 36);
    bytes.writeUInt32LE(3, 40);
    bytes.write('abc', 44);
  }
  bytes.write('data', data);
  bytes.writeUInt32LE(frames * frame, data + 4);
  return bytes;
}
