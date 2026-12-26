// A single owner prevents two workspaces from opening the microphone at once.
let owner = null;
export function claimRecording(next) {
  if (owner) throw new Error(`请先结束并保存${owner === 'classroom' ? '上课' : '口语练习'}录音，再开始新的录制`);
  owner = next;
}
export function releaseRecording(current) { if (owner === current) owner = null; }
