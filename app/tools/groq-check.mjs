// 用真实 Groq 接口检查转写通道（需要你自己的密钥）：
//   GROQ_API_KEY=gsk_... node tools/groq-check.mjs [音频文件.wav]
// 不给音频文件时，用 ffmpeg 的 flite 合成三句英语（需要 ffmpeg 带 libflite）。
// 打印：返回字段、词时间戳是否带标点、提示词对输出风格的影响、对齐结果。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as W from '../public/js/lib/whisper.js';

const key = process.env.GROQ_API_KEY;
if (!key) { console.error('请设置环境变量 GROQ_API_KEY'); process.exit(1); }
let file = process.argv[2];
if (!file) {
  file = path.join(os.tmpdir(), 'll-groq-check.wav');
  const say = (t) => `flite=text='${t}':voice=slt`;
  const T = ['The margin is the distance between the hyperplane and the closest support vectors.', 'We maximize the margin subject to the constraints on every training example.', 'Okay. Next week we will talk about the kernel trick and regularization.'];
  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  T.forEach((t) => args.push('-f', 'lavfi', '-i', say(t)));
  args.push('-f', 'lavfi', '-t', '1', '-i', 'anullsrc=r=16000:cl=mono', '-filter_complex', '[0][3][1][3][2]concat=n=5:v=0:a=1[a]', '-map', '[a]', '-ar', '16000', '-ac', '1', file);
  execFileSync('ffmpeg', args);
}
const blob = new Blob([fs.readFileSync(file)], { type: 'audio/wav' });
for (const [name, prompt] of [['无提示词', ''], ['带风格句的提示词', W.buildPrompt({ terms: ['hyperplane', 'support vectors', 'kernel trick'] })]]) {
  const r = await W.transcribeAudio({ key, blob, language: 'en', prompt, timeoutMs: 60000 });
  console.log(`\n--- ${name}\n${r.text}`);
  console.log(`词 ${r.words.length}，大写开头 ${r.words.filter((w) => /^[A-Z]/.test(w.w)).length}，带标点 ${r.words.filter((w) => /[.,;!?]$/.test(w.w)).length}；segments ${r.segments.length}`);
}
console.log('\n词时间戳示例：', JSON.stringify((await W.transcribeAudio({ key, blob, language: 'en', prompt: W.buildPrompt({}) })).words.slice(0, 4)));
