"""Local boundary tests; no model download or cloud request is required."""
import io
import json
import threading
import unittest
import urllib.request
import urllib.error
import wave
import numpy as np
import server

def wav(samples=16000,channels=1,rate=16000):
    out=io.BytesIO()
    with wave.open(out,'wb') as w:
        w.setparams((channels,2,rate,0,'NONE',''));w.writeframes(bytes(samples*channels*2))
    return out.getvalue()

class LocalServiceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        server.DIARIZER=server.EXTRACTOR=object()
        cls.http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
        cls.thread=threading.Thread(target=cls.http.serve_forever,daemon=True);cls.thread.start()
        cls.url='http://127.0.0.1:'+str(cls.http.server_port)
    @classmethod
    def tearDownClass(cls):cls.http.shutdown();cls.http.server_close();cls.thread.join()
    def request(self,path,body=None,origin='https://lt.multape.workers.dev'):
        r=urllib.request.Request(self.url+path,data=body,headers={'Origin':origin,'X-LectureLoop':'1','Content-Type':'audio/wav'})
        try:return urllib.request.urlopen(r,timeout=10)
        except urllib.error.HTTPError as e:return e
    def test_allowed_health_and_untrusted_origin(self):
        with self.request('/health') as r:self.assertTrue(json.load(r)['ready'])
        with self.request('/health',origin='http://127.0.0.1:8788') as r:self.assertTrue(json.load(r)['ready'])
        with self.request('/health',origin='https://unrelated.example') as r:self.assertEqual(r.status,403)
    def test_overlapping_speaker_fallback(self):
        class FakeSeg:
            def __init__(self, start, end, speaker): self.start, self.end, self.speaker = start, end, speaker
        class FakeResult:
            def sort_by_start_time(self): return [FakeSeg(0.0, 2.0, 0), FakeSeg(0.2, 1.8, 1)]
        class FakeDiarizer:
            def process(self, _): return FakeResult()
        class FakeExtractor:
            def create_stream(self): return {}
            def is_ready(self, _): return True
            def compute(self, _): return np.array([1.0, 0.0], dtype=np.float32)
        FakeExtractor.accept_waveform = staticmethod(lambda **kw: None)
        class Stream:
            def accept_waveform(self, **kw): pass
            def input_finished(self): pass
        ext = FakeExtractor(); ext.create_stream = lambda: Stream()
        samples = np.full(32000, 0.2, dtype=np.float32)
        out = server.infer(samples, FakeDiarizer(), ext)
        self.assertEqual([p['speaker'] for p in out['speakers']], [0, 1])
    def test_bounded_pcm_validation(self):
        self.assertEqual(len(server.decode(wav())),16000)
        for value in (wav(channels=2),wav(rate=48000),wav(samples=33*16000)):
            with self.assertRaises(ValueError):server.decode(value)
    def test_invalid_audio_and_silence(self):
        with self.request('/diarize',b'x'*100) as r:self.assertEqual(r.status,400)
        with self.request('/diarize',wav()) as r:self.assertEqual(json.load(r),{'segments':[],'speakers':[]})
    def test_split_stream_preserves_tail(self):
        with self.request('/split',wav(samples=13*16000+123)) as r:rows=[json.loads(line) for line in r]
        self.assertEqual(len(rows),2);self.assertEqual(rows[1]['start'],12);self.assertAlmostEqual(rows[1]['seconds'],1+123/16000)
    def test_invalid_import_is_reported(self):
        with self.request('/split',b'invalid media') as r:self.assertIn('error',json.load(r))

if __name__=='__main__':unittest.main()
