"""Version-bound, regenerable mobile derivative. The original PLY is never modified."""
import json,math,os,threading,uuid
from pathlib import Path
import numpy as np
from api.assets import FIELDS,read_sharp_vertices,validate_vertices
from api.storage import atomic_json

BUDGET=393216
_LOCKS=[threading.Lock() for _ in range(32)]

def build_mobile_scene(folder:Path):
    folder=Path(folder);source=folder/'scene.ply';target=folder/'scene-mobile.ply';record=folder/'scene-mobile.json'
    with _LOCKS[hash(str(folder.resolve()))%len(_LOCKS)]:
        stamp=source.stat();key={'schema':1,'size':stamp.st_size,'mtime_ns':stamp.st_mtime_ns,'budget':BUDGET}
        try:
            cached=json.loads(record.read_text())
            if cached['source']==key and target.stat().st_size==cached['bytes']:return target,cached
        except (OSError,ValueError,KeyError):pass
        vertices=read_sharp_vertices(source);count=len(vertices)
        if count>BUDGET:
            # A deterministic random sample avoids stripes in image-ordered SHARP output.
            indices=np.sort(np.random.default_rng(1729).choice(count,BUDGET,replace=False))
            output=vertices[indices].copy()
            # Preserve projected coverage at lower sampling density.
            output[:,7:10]+=math.log(count/len(output))*.5
        else:output=vertices.copy()
        validate_vertices(output)
        header=('ply\nformat binary_little_endian 1.0\nelement vertex '+str(len(output))+'\n'+''.join('property float '+field+'\n' for field in FIELDS)+'end_header\n').encode()
        temporary=target.with_name(target.name+'.'+uuid.uuid4().hex+'.tmp')
        try:
            with temporary.open('wb') as stream:stream.write(header);stream.write(output.astype('<f4',copy=False).tobytes())
            after=source.stat()
            if (after.st_size,after.st_mtime_ns)!=(stamp.st_size,stamp.st_mtime_ns):raise RuntimeError('场景版本已更新，请重试')
            os.replace(temporary,target)
            result={'source':key,'source_count':count,'count':len(output),'bytes':target.stat().st_size,'quality':'mobile'}
            atomic_json(record,result);return target,result
        finally:temporary.unlink(missing_ok=True)
