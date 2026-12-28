const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export interface Clock {
  nowMs(): number;
  nowIso(): string;
}

export interface IdGenerator {
  next(): string;
}

export const systemClock: Clock = {
  nowMs: () => Date.now(),
  nowIso: () => new Date().toISOString(),
};

export function createFixedClock(isoString: string): Clock {
  const ms = Date.parse(isoString);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid fixed clock ISO timestamp: ${isoString}`);
  }
  return {
    nowMs: () => ms,
    nowIso: () => new Date(ms).toISOString(),
  };
}

function encodeTime(nowMs: number, len = 10): string {
  let time = Math.max(0, Math.floor(nowMs));
  let out = '';
  for (let i = len - 1; i >= 0; i--) {
    const mod = time % 32;
    out = CROCKFORD[mod]! + out;
    time = Math.floor((time - mod) / 32);
  }
  return out;
}

function encodeRandom(len: number, rng: () => number): string {
  let out = '';
  for (let i = 0; i < len; i++) {
    const idx = Math.floor(rng() * 32) & 31;
    out += CROCKFORD[idx]!;
  }
  return out;
}

/**
 * 零依赖 ULID 生成器，支持在测试中注入固定时钟与随机数函数（设计文档 5.5 节）。
 */
export function createUlidGenerator(
  clock: Clock = systemClock,
  rng: () => number = () => {
    const g = globalThis.crypto;
    if (g && typeof g.getRandomValues === 'function') {
      const arr = new Uint8Array(1);
      g.getRandomValues(arr);
      return arr[0]! / 256;
    }
    return Math.random();
  },
): IdGenerator {
  let lastTime = -1;
  let lastRand = new Array<number>(16).fill(0);

  return {
    next(): string {
      const now = clock.nowMs();
      if (now === lastTime) {
        // 单调递增随机部分
        for (let i = 15; i >= 0; i--) {
          if (lastRand[i]! < 31) {
            lastRand[i] = lastRand[i]! + 1;
            break;
          }
          lastRand[i] = 0;
        }
        return encodeTime(now) + lastRand.map((v) => CROCKFORD[v]!).join('');
      }
      lastTime = now;
      const randStr = encodeRandom(16, rng);
      lastRand = Array.from(randStr).map((ch) => CROCKFORD.indexOf(ch));
      return encodeTime(now) + randStr;
    },
  };
}

export const defaultUlid = createUlidGenerator();

/**
 * 稳定 JSON 序列化（键名字典序排列），用于步骤 input_hash 计算。
 */
export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(',')}}`;
}
