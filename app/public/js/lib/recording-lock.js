// A single owner prevents two workspaces from opening the microphone at once.
let owner = null;
const LABELS = { classroom: '上课', watch: '看剧', practice: '口语练习' };
export function claimRecording(next) {
  if (owner) throw new Error(`请先结束并保存${LABELS[owner] || '当前'}录音，再开始新的录制`);
  owner = next;
}
export function releaseRecording(current) { if (owner === current) owner = null; }
export function recordingOwner() { return owner; }
