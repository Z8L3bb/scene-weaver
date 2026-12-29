"""Outpainting geometry and source-bound estimated image intrinsics."""
from pathlib import Path
import hashlib, json, math
import numpy as np
from PIL import Image

MAX_PIXELS = 2_800_000

def digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()

def padding_for(size, percent):
    w,h=size
    left=right=round(w*percent/100)
    extra=(-(w+left+right))%32
    left+=extra//2;right+=extra-extra//2
    extra=(-h)%32
    return left,right,extra//2,extra-extra//2

def validate_expansion(value):
    if not isinstance(value,dict) or set(value)-{'percent'}:
        raise ValueError('扩图设置格式无效。')
    percent=value.get('percent',15)
    if type(percent) is not int or not 5<=percent<=30:
        raise ValueError('每侧扩展幅度需为 5–30% 的整数。')
    return {'percent':percent}

def expansion_size(size,percent):
    w,h=size;l,r,t,b=padding_for(size,percent)
    result=(w+l+r,h+t+b)
    if result[0]*result[1]>MAX_PIXELS:
        raise ValueError('扩图面积过大，请减少扩展幅度或选择较小的源图。')
    return result

def camera_for_image(path):
    path=Path(path)
    with Image.open(path) as im:
        w,h=im.size
        exif=im.getexif()
        tags=exif.get_ifd(0x8769) if exif else {}
        f_mm=tags.get(41989) or tags.get(37386) or 30.
        f_mm=float(f_mm)
        if f_mm<1:f_mm=30.
        if f_mm<10:f_mm*=8.4
    f=f_mm*math.hypot(w,h)/math.hypot(36,24)
    return {'schema_version':1,'image_size':[w,h],'intrinsic':[[f,0,w/2],[0,f,h/2],[0,0,1]],
        'image_sha256':digest(path),'assumption':'estimated EXIF or 30mm-equivalent original lens; not calibrated',
        'original_image_size':[w,h],'original_focal_px':f}

def read_image_camera(image_path,camera_path=None):
    image_path=Path(image_path);camera_path=Path(camera_path or image_path.with_name('image_camera.json'))
    if not camera_path.exists():return camera_for_image(image_path)
    camera=json.loads(camera_path.read_text())
    with Image.open(image_path) as im:size=list(im.size)
    if camera.get('image_sha256')!=digest(image_path) or camera.get('image_size')!=size:
        raise ValueError('图片与相机记录不一致，请重新生成或扩图。')
    K=camera.get('intrinsic')
    if not isinstance(K,list) or len(K)!=3 or any(not isinstance(row,list) or len(row)!=3 for row in K) or any(type(v) not in (float,int) or not math.isfinite(v) for row in K for v in row) or K[0][0]<=0 or K[1][1]<=0:
        raise ValueError('图片相机参数无效。')
    return camera

def expanded_camera(camera,geometry,image_path):
    K=[row[:] for row in camera['intrinsic']]
    K[0][2]+=geometry['padding']['left'];K[1][2]+=geometry['padding']['top']
    return {**camera,'intrinsic':K,'image_size':geometry['output_size'],'image_sha256':digest(image_path),
        'parent_image_sha256':camera['image_sha256'],'source_to_output':geometry['source_to_output'],
        'focal_policy':'preserve original pixel focal length; shift principal point by padding'}

def make_canvas(source,percent,seam=24):
    source=source.convert('RGB');w,h=source.size
    size=expansion_size(source.size,percent);l,r,t,b=padding_for(source.size,percent)
    canvas=Image.fromarray(np.pad(np.asarray(source),((t,b),(l,r),(0,0)),mode='edge'))
    mask=Image.new('L',size,255)
    seam=min(seam,w//4,h//4)
    edges=[seam if p else 0 for p in (l,r,t,b)]
    sl,sr,st,sb=edges;mask.paste(0,(l+sl,t+st,l+w-sr,t+h-sb))
    geometry={'source_size':[w,h],'output_size':list(size),'padding':{'left':l,'right':r,'top':t,'bottom':b},
        'source_rectangle':[l,t,l+w,t+h],'protected_rectangle':[l+sl,t+st,l+w-sr,t+h-sb],
        'blend_edges':edges,'source_to_output':[[1,0,l],[0,1,t],[0,0,1]]}
    return canvas,mask,geometry

def preserve_center(source,generated,geometry):
    if list(generated.size)!=geometry['output_size']:raise ValueError('扩图输出尺寸与请求不一致。')
    src=np.asarray(source.convert('RGB'),dtype=np.float32);result=np.asarray(generated.convert('RGB')).copy()
    l,t,x2,y2=geometry['source_rectangle'];w,h=source.size;raw=result[t:y2,l:x2].astype(np.float32)
    yy,xx=np.indices((h,w));weight=np.ones((h,w));sl,sr,st,sb=geometry['blend_edges']
    for distance,seam in [(xx,sl),(w-1-xx,sr),(yy,st),(h-1-yy,sb)]:
        if seam:weight=np.minimum(weight,np.clip(distance/seam,0,1))
    weight=(.5-.5*np.cos(math.pi*weight))[...,None]
    merged=np.rint(src*weight+raw*(1-weight)).clip(0,255).astype('uint8');result[t:y2,l:x2]=merged
    core=(slice(st,h-sb),slice(sl,w-sr))
    return Image.fromarray(result),{'protected_region_mae_8bit':float(np.abs(merged[core].astype(float)-src[core]).mean()),
        'protected_source_fraction':(w-sl-sr)*(h-st-sb)/(w*h),'final_overlap_mae_8bit':float(np.abs(merged.astype(float)-src).mean())}
