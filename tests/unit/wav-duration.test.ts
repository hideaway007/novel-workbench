import { describe, expect, it } from 'vitest';
import { wavSeconds } from '../../src/server/http/wav-duration';
import { silentWave } from '../fixtures/test-wav';

describe('媒体用量按音频采样帧计时', () => {
  it.each([[1,1], [15999,1], [16000,1], [16001,2], [32000,2], [32001,3]])(
    '%i 个单声道采样点记为 %i 秒', (frames, seconds) => {
      expect(wavSeconds(silentWave(frames))).toBe(seconds);
    },
  );
  it('不计入附加信息、对齐字节或额外声道', () => {
    expect(wavSeconds(silentWave(44100,44100,2,true))).toBe(1);
    expect(wavSeconds(silentWave(48001,48000,2,true))).toBe(2);
  });
  it('缺数据、截断、采样格式不一致时不猜测时长', () => {
    const invalid = silentWave(20);
    invalid.writeUInt32LE(0,24);
    for (const bytes of [Buffer.from('RIFF'), silentWave(0), silentWave(40).subarray(0,47), invalid]) {
      expect(() => wavSeconds(bytes)).toThrow(/WAV/);
    }
  });
});
