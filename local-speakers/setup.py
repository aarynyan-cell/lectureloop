"""Download public model packages from the upstream sherpa-onnx releases."""
import tarfile
import urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]/'.speaker-models'
ROOT.mkdir(exist_ok=True)
BASE='https://github.com/k2-fsa/sherpa-onnx/releases/download/'
FILES=[('speaker-segmentation-models/','sherpa-onnx-pyannote-segmentation-3-0.tar.bz2'),('speaker-recongition-models/','nemo_en_titanet_small.onnx')]
for group,name in FILES:
    dest=ROOT/name
    if not dest.exists():
        print('Downloading',name,flush=True)
        request=urllib.request.Request(BASE+group+name,headers={'User-Agent':'LectureLoop local setup'})
        temporary=dest.with_suffix(dest.suffix+'.part')
        with urllib.request.urlopen(request,timeout=60) as response, temporary.open('wb') as output:
            while True:
                chunk=response.read(1024*1024)
                if not chunk:break
                output.write(chunk)
        temporary.rename(dest)
    if name.endswith('.tar.bz2'):
        with tarfile.open(dest) as archive:
            for entry in archive.getmembers():
                target=(ROOT/entry.name).resolve()
                if ROOT.resolve() not in target.parents or not entry.isfile():continue
                target.parent.mkdir(parents=True,exist_ok=True)
                with archive.extractfile(entry) as src,target.open('wb') as dst:dst.write(src.read())
print('Models ready. Their LICENSE and README files are retained beside the models.')
