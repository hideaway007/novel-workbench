import {z} from 'zod';
import {ownerKey} from './lab.js';

const frame=z.string().max(4100000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/);
const prompt=z.string().trim().min(1).max(60000);
export const mediaPayload=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('image'),prompt:prompt.max(20000),size:z.enum(['1024x1536','1536x1024','1024x1024']),pictures:z.array(frame).max(3)}),
  z.object({kind:z.literal('vision'),prompt,pictures:z.array(frame).min(1).max(24).refine(a=>a.reduce((s,v)=>s+v.length,0)<21000000)}),
  z.object({kind:z.literal('speech'),wav:z.string().max(26000000).regex(/^data:audio\/wav;base64,[A-Za-z0-9+/]+={0,2}$/)})
]);
export const mediaRequest=z.object({
  key:ownerKey,provider:ownerKey,expected:z.string().max(100),model:z.string().trim().min(1).max(180),task:mediaPayload
});
export type MediaTask=z.infer<typeof mediaPayload>;
export type MediaConnection={id:string;label:string;host:string;identity:string;deepseek?:boolean;needsKey?:boolean};
// ASR 是文件工具。标识用于本机选择及用量记录，不向语音接口发送 model 字段。
export const deepseekMedia={vision:'deepseek-flash',speech:'tools/asr',image:null} as const;
export const deepseekAudioSeconds=120;
export type MediaEvent={key:string;created:string;label:string;kind:MediaTask['kind'];model:string;units:number;state:'running'|'error'|'ready'};
export const mediaLabels={image:'绘图',speech:'语音转录',vision:'画面识别'} as const;
