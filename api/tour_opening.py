"""One-time image-directed entrances, then bound to immutable scene assets."""
from __future__ import annotations

import base64
import hashlib
import io
import json
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

from PIL import Image
from api.agent import ai_env, _extract_json_block
from api.execution import file_lock, ResourceBusy
from api.storage import atomic_json, now
from api.tour_agent import TourError, _number, _text
from api.tour_review import review_visual

REVISION = 3
SYSTEM = '''根据用户真实源图，为首次走进其3D重建空间选择起始站位、视角与进入终点。只见二维源图，没有真实地面、碰撞或图外几何；输出相对源相机的比例意图，不输出米数或绝对XYZ。起始站在已重建内容外侧远观，先停留1秒，再约10秒缓步进入；不同图片应按主体位置、近远层次、可见通道和遮挡选择左/右/正面，不套固定左侧开场。水面、悬崖和没有可辨认行进区域时终点forward_ratio为0，保守环顾，不描述为踏入水面。不要把相机放到图外建筑背面。start.side_ratio正右负左，范围-0.28至0.28；back_ratio为基于重建深度推算的远观距离倍率，0.65至1.4；height_ratio为相对源相机的小幅高度差，-0.04至0.04；zoom_ratio只决定本次固定镜头初始取景，0.9至1.1，走入中不zoom。start.look_at是源图中的初始关注点；arrival.right_ratio为进入终点相对源相机的横向偏移，-0.05至0.05，forward_ratio为终点前移，0至0.06；arrival.look_at为进入终点看向的源图目标。两处look_at坐标为源图左上原点归一化u/v，必须选真实可见内容，尽量避开重建易破损边缘。初始站位与终点应形成温和斜向进入，不强行偏离主体；高度到达时恢复源视点。reason限60字说明具体可见层次。只输出紧凑JSON：{"reason":"从左侧远看门内层次，再沿可见通道靠近","start":{"side_ratio":-0.18,"back_ratio":1.0,"height_ratio":0,"zoom_ratio":1,"look_at":{"label":"房间整体","u":0.5,"v":0.45}},"arrival":{"right_ratio":0.02,"forward_ratio":0.02,"look_at":{"label":"窗边层次","u":0.55,"v":0.45}}}。示例仅说明格式，按当前图片决定所有参数。'''


def validate_opening(value):
    if not isinstance(value, dict):
        raise ValueError('入场分析格式无效')
    def point(value):
        if not isinstance(value,dict):raise ValueError('入场关注点无效')
        return {'label':_text(value.get('label'),'关注点',60),'u':_number(value.get('u'),'u',0,1),'v':_number(value.get('v'),'v',0,1)}
    start,arrival=value.get('start'),value.get('arrival')
    if not isinstance(start,dict) or not isinstance(arrival,dict):raise ValueError('入场站位无效')
    return {'reason':_text(value.get('reason'),'入场目的',160),
            'start':{'side_ratio':_number(start.get('side_ratio'),'起点横移',-.28,.28),'back_ratio':_number(start.get('back_ratio'),'远观距离',.65,1.4),'height_ratio':_number(start.get('height_ratio'),'起点高度',-.04,.04),'zoom_ratio':_number(start.get('zoom_ratio'),'初始镜头',.9,1.1),'look_at':point(start.get('look_at'))},
            'arrival':{'right_ratio':_number(arrival.get('right_ratio'),'终点横移',-.05,.05),'forward_ratio':_number(arrival.get('forward_ratio'),'终点前移',0,.06),'look_at':point(arrival.get('look_at'))}}


def request_opening(source):
    env=ai_env()
    if not env['api_key']:raise TourError('模型服务尚未配置',503)
    content=[{'type':'text','text':'实际重建源图。请独立选择入场站位和朝向。'},{'type':'image_url','image_url':{'url':source['frame']}}]
    body={'model':env['model'],'messages':[{'role':'system','content':SYSTEM},{'role':'user','content':content}],'max_tokens':650,'temperature':.25,'enable_thinking':False}
    request=urllib.request.Request(env['base_url'].rstrip('/')+'/chat/completions',data=json.dumps(body).encode(),headers={'Content-Type':'application/json','Authorization':'Bearer '+env['api_key']},method='POST')
    began=time.monotonic()
    try:
        with urllib.request.urlopen(request,timeout=30) as response:payload=json.loads(response.read())
        profile=validate_opening(_extract_json_block(payload['choices'][0]['message']['content']))
        provider_id=_text(payload.get('id'),'模型编号',250)
        review=review_visual(env,'opening',profile,source['frame'],timeout=12)
        if not all(item['approved'] for item in review['targets']):
            raise ValueError('入场目标未获图像证据支持')
        if not review['movement_allowed']:
            profile['arrival']['forward_ratio']=0
            profile['arrival']['right_ratio']=0
    except urllib.error.HTTPError as error:
        if error.code in {401,403}:raise TourError('模型服务 账号访问受限，智能浏览将使用本地导览。',503) from error
        raise TourError('模型服务入场分析暂未完成',429 if error.code==429 else 502) from error
    except (OSError,TimeoutError) as error:raise TourError('模型服务入场分析超时',504) from error
    except (ValueError,KeyError,TypeError,IndexError) as error:raise TourError('模型服务入场分析未通过校验：'+str(error),502) from error
    return {'profile':profile,'review':review,'provider_id':provider_id,'model':env['model'],'elapsed_sec':round(time.monotonic()-began,3)}


class OpeningPlans:
    def __init__(self,directory,provider=request_opening):
        self.directory=Path(directory)/'opening-plans'
        self.provider=provider
        self.pool=ThreadPoolExecutor(max_workers=2,thread_name_prefix='scene-opening')
        self.lock=threading.Lock();self.pending={};self.errors={}
        self.sources={}

    def source(self,spec):
        path=Path(spec['_image_path']);stat=path.stat()
        signature=(str(path),stat.st_mtime_ns,stat.st_size)
        with self.lock:cached=self.sources.get(signature)
        if cached:return cached
        asset=path.read_bytes()
        with Image.open(io.BytesIO(asset)) as original:
            image=original.convert('RGB');image.thumbnail((640,640))
            buffer=io.BytesIO();image.save(buffer,'JPEG',quality=85)
        raw=buffer.getvalue()
        source={'raw':raw,'frame':'data:image/jpeg;base64,'+base64.b64encode(raw).decode(),'asset_sha256':hashlib.sha256(asset).hexdigest(),'input_sha256':hashlib.sha256(raw).hexdigest(),'dimensions':image.size}
        with self.lock:
            if len(self.sources)>=64:self.sources.pop(next(iter(self.sources)))
            self.sources[signature]=source
        return source

    def identity(self,spec,source):
        value={'revision':REVISION,'job_id':spec['job_id'],'source_version_id':spec['source_version_id'],'source_sha256':source['asset_sha256'],'model':ai_env()['model']}
        key=hashlib.sha256(json.dumps(value,sort_keys=True).encode()).hexdigest()
        return key,value

    def read(self,key,binding):
        try:
            record=json.loads((self.directory/'images'/f'{key}.json').read_text())
            if record.get('key')!=key or record.get('source_binding')!=binding or not record.get('provider_id'):return None
            return {**record,'profile':validate_opening(record['profile'])}
        except (OSError,ValueError,KeyError,TypeError):return None

    def generate(self,spec):
        source=self.source(spec);key,binding=self.identity(spec,source)
        with file_lock(self.directory/'locks'/f'{key}.lock',wait=True,timeout=65):
            cached=self.read(key,binding)
            if cached:return cached
            result=self.provider(source)
            record={**result,'profile':validate_opening(result['profile']),'key':key,'source_binding':binding,'input_sha256':source['input_sha256'],'input_dimensions':source['dimensions'],'created_at':now()}
            if not record.get('provider_id'):raise ValueError('入场决定缺少真实模型编号')
            atomic_json(self.directory/'images'/f'{key}.json',record)
            (self.directory/'images'/f'{key}.jpg').write_bytes(source['raw'])
            return record

    def _generate(self,spec,key):
        try:self.generate(spec)
        except Exception as error:
            message=error.message if isinstance(error,TourError) else str(error)
            with self.lock:self.errors[key]=(time.monotonic(),message)
            atomic_json(self.directory/'errors'/f'{key}.json',{'error':message,'time':now()})
        finally:
            with self.lock:self.pending.pop(key,None)

    def ensure(self,spec,*,background=True):
        source=self.source(spec);key,binding=self.identity(spec,source)
        record=self.read(key,binding)
        if record:return self.bind(spec,record)
        if not background:return self.bind(spec,self.generate(spec))
        with self.lock:
            failure=self.errors.get(key)
            if failure and time.monotonic()-failure[0]<60:return {'status':'failed','detail':failure[1]}
            if key not in self.pending and len(self.pending)<32:
                self.pending[key]=True
                self.pool.submit(self._generate,spec.copy(),key)
        return {'status':'preparing'}

    def bind(self,spec,record):
        value={**record,'status':'ready','cached':True,'scene_id':spec.get('scene_id')}
        if not spec.get('camera') or not (spec['_path']/'scene.ply').is_file():return value
        stat=(spec['_path']/'scene.ply').stat()
        binding={'scene_id':spec['scene_id'],'source_key':record['key'],'camera':spec['camera'],'ply_size':stat.st_size,'ply_mtime_ns':stat.st_mtime_ns}
        scene_key=hashlib.sha256(json.dumps(binding,sort_keys=True).encode()).hexdigest()
        target=self.directory/'scenes'/f'{scene_key}.json'
        value.update(scene_key=scene_key,scene_binding=binding)
        try:existing=json.loads(target.read_text())
        except (OSError,ValueError):existing=None
        if existing!=value:atomic_json(target,value)
        return value


@lru_cache(maxsize=8)
def opening_plans(directory):
    return OpeningPlans(directory)


def schedule_image_opening(data_dir,job_id,version_id):
    target=Path(data_dir)/job_id/'versions'/version_id
    spec={'job_id':job_id,'source_version_id':version_id,'_image_path':target/'image.png','_path':target,'scene_id':None,'camera':None}
    try:opening_plans(Path(data_dir).parent/'tour').ensure(spec)
    except (OSError,ValueError,RuntimeError):pass
