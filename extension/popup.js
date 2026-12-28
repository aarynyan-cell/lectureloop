const $ = (s) => document.querySelector(s);
const saved = await chrome.storage.local.get(['app','language']);
if (saved.app) $('#app').value = saved.app;
if (['auto','fr','en','en-fr'].includes(saved.language)) $('#language').value=saved.language;
$('#connect').onclick = async () => {
  $('#connect').disabled = true; $('#status').textContent = '正在连接…';
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const app = $('#app').value;
    const language=$('#language').value;
    await chrome.storage.local.set({ app,language });
    const r = await chrome.runtime.sendMessage({ type: 'CONNECT', tabId: tab.id, app, language, audio: $('#audio').checked });
    if (!r?.ok) throw new Error(r?.error || '连接失败');
    window.close();
  } catch (e) { $('#status').textContent = e.message; }
  finally { $('#connect').disabled = false; }
};
$('#stop').onclick = async () => { await chrome.runtime.sendMessage({ type: 'STOP' }); $('#status').textContent = '已断开，音频采集已停止'; };
