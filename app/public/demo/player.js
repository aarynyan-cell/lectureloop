const video = document.querySelector('video');
const query = new URLSearchParams(location.search), language = query.get('lang') === 'fr' ? 'fr' : 'en';
const checkbox = document.querySelector('#native-captions');
checkbox.checked = query.get('captions') !== 'off';
document.querySelector('#demo-language').value = language;
document.querySelector('#demo-language').onchange = e => { const url = new URL(location.href); url.searchParams.set('lang',e.target.value); url.searchParams.set('captions',checkbox.checked ? 'on' : 'off'); location.href = url.href; };
if (language === 'fr') {
  document.title = 'LectureLoop · 原创法语对话演示';
  document.querySelector('h1').textContent = 'Parlons à notre rythme.';
  video.querySelector('source').src = 'demo/conversation-fr.mp4';
  const track = video.querySelector('track'); track.src = 'demo/conversation.fr.vtt'; track.srclang = 'fr'; track.label = 'Français';
  document.querySelector('#original-subtitles').href = 'demo/conversation.fr.vtt';
  document.querySelector('#translated-subtitles').href = 'demo/conversation-fr.zh.vtt';
  video.load();
}
const setTracks = () => { for (const track of video.textTracks) track.mode = checkbox.checked ? 'showing' : 'disabled'; };
video.addEventListener('loadedmetadata',setTracks); setTracks();
document.querySelector('#start-demo').onclick = () => video.play();
document.querySelector('#reset-demo').onclick = () => { video.pause(); video.currentTime = 0; };

checkbox.onchange = setTracks;
