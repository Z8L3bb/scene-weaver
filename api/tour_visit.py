"""Live decisions following a deterministic distant-to-inside entrance."""
import json
import logging
import time
import urllib.error
import urllib.request

from api.agent import _extract_json_block, ai_env
from api.tour_agent import TourError, _number, _text
from api.storage import atomic_json
from api.tour_entry import cache_identity
from pathlib import Path
import hashlib
from api.tour_review import review_visual, reviewed_visit

logger = logging.getLogger(__name__)

VISIT_DURATION_MS = 120000
MAX_LIVE_FRAMES = 12
OBSERVATION_CUTOFF_MS = 110000

SYSTEM = '''为120秒的3D步入体验规划进入后的2至3个连贯观察动作。每个session_id是一次新的独立观察，请重新分析本次源图和实时3D画面来选择路线。0至1秒从侧前方远观高斯边缘，1至10.8秒保持固定镜头倍率，通过真实位移缓慢斜向走入，随后站定1秒适应空间，从11.8秒开始观察至120秒；entry_mode为inside时已经通过空间门进入，停留1秒后直接观察，不要再规划远观或重复走入。探索期间会持续收到新截图，每次只规划接下来的1至3步，不把动作拉长到两分钟，也不重放已经完成的观察。此后由你根据源图与实时3D图决定如何像人初次走进完全陌生的空间一样观察。进入后的第一步优先身体站定，慢慢看一处眼前清楚的环境线索；随后再看另一方向、上下细节或小步探索。源图预分析优先选择2至3个有空间关系的不同目标或方向；实时修正可只规划一个短动作，steps必须包含1至3项，不输出空路线或更多步骤。给每个观察足够停留时间，不追求快速扫景或观光运镜。不要只zoom：根据画面层次选择侧身看近景、向另一侧环顾、抬头看屋顶/树冠、低头看近景、停留或小步靠近。身体移动与目光独立，避免反复回中。没有地面或水面时身体保持原位，仅环顾。远观空白是已知重建边缘。focus.u/v为源图左上归一化坐标，选真实可见目标；gaze为对该目标朝向的附加偏转，yaw正左负右，pitch正上负下。一般用focus决定看哪里，gaze为0，需扫视才加偏转。
只输出紧凑JSON，不添加Markdown或解释：{"reason":"进入后观察两侧层次","steps":[{"mode":"look","focus":{"label":"左侧近景","u":0.3,"v":0.5},"body":{"forward_ratio":0,"right_ratio":0},"gaze":{"yaw_deg":0,"pitch_deg":0},"zoom_ratio":1,"duration_ms":3500},{"mode":"look","focus":{"label":"高处可见结构","u":0.6,"v":0.25},"body":{"forward_ratio":0,"right_ratio":0},"gaze":{"yaw_deg":0,"pitch_deg":0},"zoom_ratio":1,"duration_ms":3500}]}。
mode仅look/walk/pause/detail；每步都包含上述字段。身体偏移是相对进入终点的总目标，不逐步累加，forward_ratio范围-0.04至0.08，right_ratio范围-0.055至0.055。只在明确有近远层次、当前3D完整且有可见通道时小步移动。gaze两值范围-10至10度。duration_ms范围2000至10000，客户端按剩余时间分配。身体移动时镜头固定，zoom_ratio应为1。站定且mode为detail时才可1至1.15，不依赖zoom展示空间。不要虚构图外几何、地面或声称抵达物体。新截图到来时参考当前实际state、previous_decision、current_step、current_step_progress和completed_observations。已完成的观察不要重新播放；当前画面出现新的层次、目标不清楚或当前路线已接近结束时，规划尚未观察的目标和方向。reason限20字。只有当前动作尚在进行且画面适合继续时才仅输出{"directive":"continue","reason":"继续当前观察"}，不要重复规划。''' 


def validate_visit(value):
    if isinstance(value,dict) and value.get('directive') in {'continue','stop'}:return {'directive':value['directive'],'reason':_text(value.get('reason'),'观察目的',100)}
    if isinstance(value,dict) and isinstance(value.get('steps'),list):
        if not 1<=len(value['steps'])<=3:raise ValueError('观察路线需要1至3步')
        steps=[]
        for step in value['steps']:
            if not isinstance(step,dict) or step.get('mode') not in {'look','walk','pause','detail'}:raise ValueError('观察动作类型无效')
            focus=step.get('focus') or {};body=step.get('body') or {};gaze=step.get('gaze') or {}
            item={'mode':step['mode'],'focus':{'label':_text(focus.get('label'),'关注点',60),'u':_number(focus.get('u'),'u',0,1),'v':_number(focus.get('v'),'v',0,1)},'body':{'forward_ratio':_number(body.get('forward_ratio'),'前后步行',-.04,.08),'right_ratio':_number(body.get('right_ratio'),'侧向步行',-.055,.055)},'gaze':{'yaw_deg':_number(gaze.get('yaw_deg'),'左右环顾',-10,10),'pitch_deg':_number(gaze.get('pitch_deg'),'上下环顾',-10,10)},'zoom_ratio':_number(step.get('zoom_ratio'),'镜头倍率',1,1.15),'duration_ms':_number(step.get('duration_ms'),'动作时间',2000,10000)}
            if item['zoom_ratio']!=1 and (item['mode']!='detail' or any(item['body'].values())):
                raise ValueError('仅站定观察细节可以拉近镜头')
            if step.get('hold_body') is True:item['hold_body']=True
            steps.append(item)
        return {'steps':steps,'reason':_text(value.get('reason'),'观察目的',100)}
    if not isinstance(value, dict) or value.get('mode') not in {'observe', 'approach', 'detail'} or not isinstance(value.get('focus'), dict): raise ValueError('实时观察决定无效')
    focus=value['focus']
    result={'mode':value['mode'], 'focus':{'label':_text(focus.get('label'),'关注点',60),'u':_number(focus.get('u'),'u',0,1),'v':_number(focus.get('v'),'v',0,1)},'forward_ratio':_number(value.get('forward_ratio'),'靠近范围',0,.08),'zoom_ratio':_number(value.get('zoom_ratio'),'细节拉近',1,1.3),'reason':_text(value.get('reason'),'观察目的',100)}
    if result['mode']=='observe' and (result['forward_ratio']!=0 or result['zoom_ratio']!=1):raise ValueError('环顾不能包含推进或镜头拉近')
    if result['mode']=='approach' and result['zoom_ratio']!=1:raise ValueError('靠近时镜头比例应保持1')
    if value.get('hold_body') is True:result['hold_body']=True
    return result


def visit_cache_key(scene,source):
    return hashlib.sha256(('unfamiliar-visit-v5:'+cache_identity(scene,source)).encode()).hexdigest()


def remember_visit(directory,scene,source,result):
    if not result.get('provider_id') or result.get('directive'):return
    key=visit_cache_key(scene,source)
    atomic_json(Path(directory)/f'{key}.json',{'key':key,'decision':{**result,**validate_visit(result)}})


def cached_visit(directory,scene,source):
    try:
        key=visit_cache_key(scene,source)
        record=json.loads((Path(directory)/f'{key}.json').read_text())
        if record['key']!=key or not record['decision'].get('provider_id'):return None
        return {**record['decision'],**validate_visit(record['decision']),'cached':True,'input_kind':'cached-render-decision'}
    except (OSError,ValueError,KeyError,TypeError):return None


def request_visit(frame, context, source, *, timeout=25):
    env=ai_env()
    if not env['api_key']:raise TourError('模型服务 尚未配置。',503)
    public={key:context[key] for key in ('session_id','phase','elapsed_ms','remaining_ms','entry_mode','exploration_start_ms','state','entry_anchor','previous_focus','previous_decision','current_step','current_step_progress','completed_observations') if key in context}
    depth=context.get('depth') or {}
    public['depth']={key:depth.get(key) for key in ('columns','rows','near_ratio','median_ratio','far_ratio')}
    public['depth']['depth_ratio_grid']=[round(value,2) if value is not None else None for value in depth.get('depth_ratio_grid',[])]
    content=[{'type':'text','text':json.dumps(public,ensure_ascii=False,separators=(',',':'))},{'type':'text','text':'源图，关注点坐标按此图。'},{'type':'image_url','image_url':{'url':source['frame']}}]
    if frame:content.extend([{'type':'text','text':'当前真实3D截图。'},{'type':'image_url','image_url':{'url':frame}}])
    else:content.append({'type':'text','text':'3D还在加载，此轮根据源图规划进入后的观察顺序，身体先保守；进入时会提供真实3D画面修正。'})
    instruction=SYSTEM+' 画面证据不足、没有新的可辨目标时输出{"directive":"stop","reason":"没有新的可确认目标"}，交还自由浏览，不重复观察来凑满时长。'
    body={'model':env['model'],'messages':[{'role':'system','content':instruction},{'role':'user','content':content}],'max_tokens':950,'temperature':.5,'enable_thinking':False}
    request=urllib.request.Request(env['base_url'].rstrip('/')+'/chat/completions',data=json.dumps(body).encode(),headers={'Content-Type':'application/json','Authorization':'Bearer '+env['api_key']},method='POST')
    started=time.monotonic()
    remaining=context.get('remaining_ms',VISIT_DURATION_MS)
    timeout=min(timeout,max(1,remaining/1000-3))
    try:
        with urllib.request.urlopen(request,timeout=timeout) as response:payload=json.loads(response.read())
        decision=validate_visit(_extract_json_block(payload['choices'][0]['message']['content']))
        if decision.get('directive')=='continue' and not context.get('previous_decision'):raise ValueError('没有可继续的路线')
    except urllib.error.HTTPError as error:
        if error.code in {401,403}:raise TourError('模型服务 账号访问受限，已切换本地导览。',503) from error
        raise TourError('模型服务 暂未完成短场景观察。',429 if error.code==429 else 502) from error
    except (TimeoutError,OSError) as error:raise TourError('模型服务 观察未在本段时间内完成。',504) from error
    except (ValueError,KeyError,IndexError,TypeError) as error:raise TourError('模型服务 观察决定未通过校验：'+str(error),502) from error
    review=None
    if not decision.get('directive'):
        try:
            review=review_visual(env,'visit',decision,source['frame'],frame,context,
                                 timeout=timeout-(time.monotonic()-started))
            decision=reviewed_visit(decision,review,live=bool(frame),completed=context.get('completed_observations',[]))
        except (OSError,ValueError,KeyError,IndexError,TypeError,TimeoutError) as error:
            logger.warning('Visual visit review unavailable cause=%s elapsed=%.3f',
                           type(error).__name__, time.monotonic()-started)
            decision={'directive':'stop','reason':'视觉审核暂不可用，已交还自由浏览'}
    return {**decision,'review':review,'model':env['model'],'provider_id':payload.get('id'),'elapsed_sec':round(time.monotonic()-started,3),'source_sha256':source['metadata']['input_sha256'],'input_sha256':context.get('input_sha256') if frame else None,'input_kind':'source-and-live-render' if frame else 'source-preparation'}
