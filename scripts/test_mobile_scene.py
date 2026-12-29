import sys,tempfile,unittest,hashlib,json
from pathlib import Path
from unittest.mock import patch
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from api.mobile_scene import build_mobile_scene
from api.assets import FIELDS,read_sharp_vertices

def source(folder,count=100):
 values=np.zeros((count,14),dtype='<f4');values[:,0]=np.arange(count);values[:,2]=2;values[:,7:10]=-2;values[:,10]=1
 header=('ply\nformat binary_little_endian 1.0\nelement vertex '+str(count)+'\n'+''.join('property float '+f+'\n' for f in FIELDS)+'end_header\n').encode()
 (folder/'scene.ply').write_bytes(header+values.tobytes());return values
class MobileSceneTest(unittest.TestCase):
 def test_derivative_cache_and_source_preservation(self):
  with tempfile.TemporaryDirectory() as folder,patch('api.mobile_scene.BUDGET',20):
   root=Path(folder);original=source(root);digest=hashlib.sha256((root/'scene.ply').read_bytes()).digest()
   target,meta=build_mobile_scene(root);mobile=read_sharp_vertices(target)
   self.assertEqual(len(mobile),20);self.assertEqual(meta['source_count'],100)
   self.assertEqual(hashlib.sha256((root/'scene.ply').read_bytes()).digest(),digest)
   self.assertTrue(set(mobile[:,0]).issubset(set(original[:,0])))
   np.testing.assert_allclose(mobile[:,7:10],-2+np.log(5)*.5,rtol=1e-5)
   stamp=target.stat().st_mtime_ns;self.assertEqual(build_mobile_scene(root)[1],meta);self.assertEqual(target.stat().st_mtime_ns,stamp)
   source(root,120);self.assertEqual(build_mobile_scene(root)[1]['source_count'],120)
 def test_small_scene_retains_all_points_and_invalid_source_does_not_publish(self):
  with tempfile.TemporaryDirectory() as folder:
   root=Path(folder);values=source(root,12);target,_=build_mobile_scene(root);np.testing.assert_array_equal(read_sharp_vertices(target),values)
   before=target.read_bytes();(root/'scene.ply').write_bytes(b'broken')
   with self.assertRaises(ValueError):build_mobile_scene(root)
   self.assertEqual(target.read_bytes(),before)
if __name__=='__main__':unittest.main()
