const video = document.querySelector('video');
document.querySelector('#start-demo').onclick = () => video.play();
document.querySelector('#reset-demo').onclick = () => { video.pause(); video.currentTime = 0; };

document.querySelector('#native-captions').onchange = (event) => { for (const track of video.textTracks) track.mode = event.target.checked ? 'showing' : 'disabled'; };
