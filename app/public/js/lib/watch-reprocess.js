// Read and transcribe one stored WAV at a time; a multi-hour recording never
// becomes a multi-hour in-memory Blob or an unbounded upload queue.
export async function reprocessRecording({segments,readAudio,queue,signal,next=0,onProgress=()=>{}}){
  for(let i=next;i<segments.length;i++){
    signal.throwIfAborted();
    const s=segments[i],row=await readAudio(s.key);
    if(!row?.blob)throw new Error('本地录音片段缺失，请恢复完整备份');
    const bytes=new Uint8Array(await row.blob.arrayBuffer());let binary='';
    for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
    signal.throwIfAborted();
    const accepted=queue.add({id:'reprocess-'+s.key,start:s.start,seconds:s.seconds,rate:s.rate||1,data:btoa(binary)});
    if(accepted===false)throw new Error(queue.lastError||'录音片段无法加入听写队列，进度已保留；请检查片段格式和长度');
    await queue.idle();signal.throwIfAborted();
    if(queue.paused)throw new Error(`${queue.lastError||'听写已暂停'}。进度已保存，处理上述原因后可点“继续重新听写”`);
    await onProgress(i+1,segments.length);
  }
}
