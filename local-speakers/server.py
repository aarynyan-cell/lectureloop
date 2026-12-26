"""Local-only, stateless diarization. Audio stays in RAM for one bounded request."""
import io
import json
import os
import threading
import wave
import subprocess
import tempfile
import base64
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import numpy as np
import sherpa_onnx

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / '.speaker-models'
ORIGINS = {'https://lt.multape.workers.dev'} | {f'http://{host}:{port}' for host in ('127.0.0.1', 'localhost') for port in range(8787, 8798)}
LOCK = threading.Lock()
IMPORT_LOCK = threading.Lock()
MAX_BYTES = 1100000

def create_models():
    embedding = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=str(MODELS / 'nemo_en_titanet_small.onnx'), num_threads=1)
    config = sherpa_onnx.OfflineSpeakerDiarizationConfig(
        segmentation=sherpa_onnx.OfflineSpeakerSegmentationModelConfig(
            pyannote=sherpa_onnx.OfflineSpeakerSegmentationPyannoteModelConfig(model=str(MODELS / 'sherpa-onnx-pyannote-segmentation-3-0' / 'model.int8.onnx')), num_threads=1),
        embedding=embedding,
        clustering=sherpa_onnx.FastClusteringConfig(num_clusters=-1, threshold=.5),
        min_duration_on=.3, min_duration_off=.4)
    if not config.validate():
        raise RuntimeError('Missing models. Run local-speakers/setup.py first.')
    return sherpa_onnx.OfflineSpeakerDiarization(config), sherpa_onnx.SpeakerEmbeddingExtractor(embedding)

def decode(data):
    with wave.open(io.BytesIO(data), 'rb') as wav:
        if wav.getnchannels() != 1 or wav.getsampwidth() != 2 or wav.getframerate() != 16000 or wav.getnframes() > 32*16000:
            raise ValueError('Expected at most 32 seconds of mono 16 kHz PCM16 WAV')
        samples = np.frombuffer(wav.readframes(wav.getnframes()), dtype='<i2').astype(np.float32)/32768
    return samples

def infer(samples, diarizer, extractor):
    if len(samples) < 8000 or float(np.max(np.abs(samples))) < .003:
        return {'segments': [], 'speakers': []}
    segments = [{'start':float(r.start),'end':min(float(r.end),len(samples)/16000),'speaker':int(r.speaker)} for r in diarizer.process(samples).sort_by_start_time()]
    profiles=[]
    for label in dict.fromkeys(s['speaker'] for s in segments):
        # Ignore overlap when building a representative voice, cap at 15 seconds.
        clips=[]
        for s in segments:
            if s['speaker'] != label: continue
            if any(o['speaker']!=label and min(o['end'],s['end'])>max(o['start'],s['start']) for o in segments): continue
            clips.append(samples[int(s['start']*16000):int(s['end']*16000)])
        if not clips:
            raw = [s for s in segments if s['speaker'] == label]
            if not raw: continue
            best = max(raw, key=lambda s: s['end'] - s['start'])
            clips = [samples[int(best['start']*16000):int(best['end']*16000)]]
        pcm=np.concatenate(clips)[:240000]
        stream=extractor.create_stream();stream.accept_waveform(sample_rate=16000,waveform=pcm);stream.input_finished()
        if extractor.is_ready(stream): profiles.append({'speaker':label,'embedding':np.asarray(extractor.compute(stream)).tolist()})
    return {'segments':segments,'speakers':profiles}

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_): pass # Do not log audio or request contents.
    def allowed(self):
        return self.headers.get('Host','').split(':')[0] in ('127.0.0.1','localhost') and self.headers.get('Origin') in ORIGINS | {None}
    def reply(self,status,value):
        data=json.dumps(value).encode();self.send_response(status)
        if self.headers.get('Origin') in ORIGINS:
            self.send_header('Access-Control-Allow-Origin',self.headers['Origin']);self.send_header('Vary','Origin')
        self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(data)));self.end_headers();self.wfile.write(data)
    def do_OPTIONS(self):
        if not self.allowed(): return self.reply(403,{'error':'Origin not allowed'})
        self.send_response(204);self.send_header('Access-Control-Allow-Origin',self.headers.get('Origin','http://127.0.0.1:8787'));self.send_header('Access-Control-Allow-Methods','GET, POST, OPTIONS');self.send_header('Access-Control-Allow-Headers','Content-Type, X-LectureLoop');self.send_header('Access-Control-Allow-Private-Network','true');self.end_headers()
    def do_GET(self):
        if not self.allowed(): return self.reply(403,{'error':'Origin not allowed'})
        return self.reply(200,{'ready':True,'engine':'sherpa-onnx','local':True,'maxSeconds':32}) if self.path=='/health' else self.reply(404,{'error':'Not found'})
    def do_POST(self):
        if not self.allowed() or self.headers.get('X-LectureLoop')!='1':return self.reply(403,{'error':'Origin or client not allowed'})
        if self.path=='/split':return self.split_audio()
        if self.path!='/diarize':return self.reply(404,{'error':'Not found'})
        try: size=int(self.headers.get('Content-Length','0'))
        except ValueError:return self.reply(400,{'error':'Invalid size'})
        if not 44<size<=MAX_BYTES:return self.reply(413,{'error':'Audio chunk too large'})
        if not LOCK.acquire(blocking=False):return self.reply(429,{'error':'本地分析繁忙，请稍后继续'})
        try:return self.reply(200,infer(decode(self.rfile.read(size)),DIARIZER,EXTRACTOR))
        except (ValueError,wave.Error,EOFError):return self.reply(400,{'error':'Invalid PCM WAV'})
        except Exception:return self.reply(500,{'error':'本地说话人分析失败，可保留录音后重试'})
        finally:LOCK.release()
    def split_audio(self):
        try:size=int(self.headers.get('Content-Length','0'))
        except ValueError:return self.reply(400,{'error':'Invalid size'})
        if not 0<size<=1024**3:return self.reply(413,{'error':'单个文件上限为 1 GB'})
        if not IMPORT_LOCK.acquire(blocking=False):return self.reply(429,{'error':'另一个录音正在分段，请稍后重试'})
        process=None; headers_sent=False
        try:
            import imageio_ffmpeg
            with tempfile.TemporaryDirectory(prefix='lectureloop-') as folder:
                path=Path(folder)/'input';remaining=size
                with path.open('wb') as output:
                    while remaining:
                        block=self.rfile.read(min(1024*1024,remaining))
                        if not block:raise ValueError('Incomplete upload')
                        output.write(block);remaining-=len(block)
                process=subprocess.Popen([imageio_ffmpeg.get_ffmpeg_exe(),'-nostdin','-v','error','-i',str(path),'-vn','-ac','1','-ar','16000','-f','s16le','pipe:1'],stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
                self.send_response(200)
                if self.headers.get('Origin') in ORIGINS:self.send_header('Access-Control-Allow-Origin',self.headers['Origin'])
                self.send_header('Content-Type','application/x-ndjson');self.send_header('Cache-Control','no-store');self.send_header('Connection','close');self.end_headers();self.close_connection=True;headers_sent=True
                start=0
                while True:
                    block=process.stdout.read(12*32000)
                    if not block:break
                    data=io.BytesIO()
                    with wave.open(data,'wb') as out:out.setparams((1,2,16000,0,'NONE',''));out.writeframes(block)
                    seconds=len(block)/32000
                    self.wfile.write((json.dumps({'start':start,'seconds':seconds,'data':base64.b64encode(data.getvalue()).decode()})+'\n').encode());self.wfile.flush();start+=seconds
                if process.wait()!=0:self.wfile.write(b'{"error":"Audio decoding failed"}\n')
        except (BrokenPipeError,ConnectionResetError):pass
        except Exception:
            if not headers_sent:self.reply(400,{'error':'无法读取音频文件，请检查文件后重试'})
            else:
                try:self.wfile.write(b'{"error":"Audio import failed"}\n')
                except OSError:pass
        finally:
            if process and process.poll() is None:process.kill();process.wait()
            if process and process.stdout:process.stdout.close()
            IMPORT_LOCK.release()

if __name__=='__main__':
    DIARIZER,EXTRACTOR=create_models()
    print('LectureLoop speakers ready: http://127.0.0.1:8766',flush=True)
    ThreadingHTTPServer(('127.0.0.1',8766),Handler).serve_forever()
