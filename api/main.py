"""Productized API entrypoint.

Routes expose the scene assistant -> FLUX -> SHARP -> viewer pipeline.
The service intentionally does not load GPU models at import time.
"""
from __future__ import annotations

import json
import os
import shutil
import uuid
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Dict, List, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from api.assets import read_camera

from api.jobs import job_dir, validate_job_id
from api.tools import tool_schemas, list_tools
from api import agent as agent_service
from api.tasks import TaskManager, JobBusy
from api.execution import ResourceBusy
from api import projects
from api.accounts import Accounts, actor, ENTRY_COOKIE, GUEST_MAX_AGE
from api.entrypoints import entry
from api.account_routes import install as install_accounts
from api.image_parameters import validate_settings
from api.cover_design import CoverDesignService

ROOT = Path(__file__).resolve().parents[1]
DATA_DIR = Path(os.environ.get("DATA_DIR", str(ROOT / "data/jobs"))).resolve()

AUTH_DB = Path(os.environ.get('SCENE_AUTH_DB', str(DATA_DIR.parent / 'auth/accounts.sqlite3')))
accounts = Accounts(AUTH_DB, enabled=os.environ.get('SCENE_AUTH_REQUIRED', '1' if AUTH_DB.exists() else '0') == '1',
                    user_login_required=os.environ.get('SCENE_USER_LOGIN_REQUIRED', '0') == '1')

@asynccontextmanager
async def lifespan(app):
    if accounts.enabled:
        accounts.initialize()
        accounts.migrate_showcase(DATA_DIR)
    manager = TaskManager(DATA_DIR)
    manager.start()
    app.state.tasks = manager
    covers = CoverDesignService(DATA_DIR, busy=lambda job: bool(manager.active(job)))
    app.state.cover_designs = covers
    try:
        covers.start()
        yield
    finally:
        try:
            covers.stop()
        finally:
            manager.stop()


app = FastAPI(title="scene-weaver", version="1.0.0", lifespan=lifespan)
ALLOWED_ORIGINS = [value.strip().rstrip("/") for value in os.environ.get(
    "SCENE_CORS_ORIGINS", "http://127.0.0.1:8000,http://localhost:8000,http://127.0.0.1:5173,http://localhost:5173"
).split(",") if value.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type"],
)


@app.middleware("http")
async def check_write_origin(request, call_next):
    audience=entry(request)
    path=request.url.path
    management=path.startswith('/admin') or path in {'/projects/showcase-order','/tools','/openapi.json','/docs','/redoc'} or path.startswith('/tools/')
    authorization=request.headers.get('authorization','')
    automation=accounts.automation(authorization[7:]) if accounts.enabled and audience=='user' and authorization.startswith('Bearer ') else None
    if accounts.enabled and audience=='user' and authorization.startswith('Bearer ') and not automation:
        return JSONResponse({'detail':'自动执行凭证已失效'},status_code=401)
    automation_tool=bool(automation and request.method=='GET' and (path=='/tools' or path.startswith('/tools/')))
    if audience=='user' and management and not automation_tool:
        return JSONResponse({'detail':'此入口不提供管理功能'},status_code=404)
    if automation and not (path=='/health' or path=='/projects' or path=='/jobs' or path.startswith('/jobs/') or path.startswith('/tasks/') or automation_tool):
        return JSONResponse({'detail':'自动执行凭证不支持此操作'},status_code=403)
    origin = request.headers.get("origin")
    same_origin = str(request.base_url).rstrip("/")
    if request.method == "POST" and origin and origin != same_origin and (accounts.enabled or origin not in ALLOWED_ORIGINS):
        return JSONResponse(status_code=403, content={"detail": "此网页来源不允许提交任务，请使用本地工作台。"})
    user = None
    guest_token = None
    if accounts.enabled:
        public = request.url.path in {'/login','/auth/login','/auth/entry'} or request.url.path.startswith('/auth/ui/')
        if not public:
            user = automation or accounts.session(request.cookies.get(ENTRY_COOKIE[audience],''),audience)
            if not user and audience=='user' and not accounts.user_login_required:
                guest_token,user=accounts.guest()
            if not user:
                if request.method=='GET' and 'text/html' in request.headers.get('accept',''):
                    return RedirectResponse('/login',status_code=303)
                return JSONResponse({'detail':'请先登录'},status_code=401)
    token=actor.set(user)
    try:
        path=request.url.path; parts=path.strip('/').split('/')
        if accounts.enabled and user:
            if management and not automation_tool:
                accounts.admin()
            if len(parts)>1 and parts[0]=='jobs':
                validate_job_id(parts[1])
                tour=len(parts)==6 and parts[4]=='tour' and parts[5] in {'opening','prepare','decide'}
                clone=len(parts)==3 and parts[2]=='clone'
                write=request.method=='POST' and not tour and not clone
                private=path.endswith('/chat/prompt') or path.endswith('/cover-design')
                accounts.require(parts[1],DATA_DIR,write=write or private)
            if len(parts)>1 and parts[0]=='tasks':
                try: job=_tasks().get(parts[1])['job_id']
                except KeyError: raise HTTPException(404,'task not found')
                accounts.require(job,DATA_DIR,write=True)
            if len(parts)>1 and parts[0]=='trash':
                validate_job_id(parts[1]);record=projects.read_json(DATA_DIR/'.trash'/parts[1]/'trash.json',{})
                accounts.require(record.get('job_id',''),DATA_DIR,write=True)
        response=await call_next(request)
        if accounts.enabled:response.headers['Cache-Control']='private, no-store'
        if guest_token:
            response.set_cookie(ENTRY_COOKIE['user'],guest_token,max_age=GUEST_MAX_AGE,
                                httponly=True,secure=request.url.scheme=='https',samesite='lax',path='/')
        return response
    except HTTPException as error:
        return JSONResponse({'detail':error.detail},status_code=error.status_code)
    except ValueError as error:
        return JSONResponse({'detail':str(error)},status_code=400)
    finally:actor.reset(token)


def _tasks():
    return app.state.tasks

install_accounts(app, accounts, _tasks)


@app.exception_handler(ResourceBusy)
async def busy_resource(request, error):
    detail = {"code": "job_busy", "message": str(error)}
    if isinstance(error, JobBusy):
        detail["task_id"] = error.task["task_id"]
    return JSONResponse(status_code=409, content={"detail": detail})


def _job_path(job_id: str) -> Path:
    validate_job_id(job_id)
    if not (DATA_DIR / job_id).exists() and (_tasks().latest(job_id) or any((DATA_DIR / ".trash").glob(f"{job_id}--*"))):
        raise HTTPException(status_code=404, detail="项目已移入回收站或删除，请新建项目。")
    existed=(DATA_DIR/job_id).exists()
    if existed:accounts.require(job_id,DATA_DIR,write=True)
    result=job_dir(DATA_DIR,job_id)
    if not existed:accounts.bind(job_id)
    return result


def _existing_job(job_id: str) -> Path:
    validate_job_id(job_id)
    path = DATA_DIR / job_id
    if not path.is_dir():
        raise HTTPException(status_code=404, detail="job not found")
    return path


def _nonempty(path):
    return path.is_file() and path.stat().st_size > 0


def _read_json(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return default


def _submit(job_id, operation, payload):
    validate_job_id(job_id)
    if (DATA_DIR/job_id).exists():accounts.require(job_id,DATA_DIR,write=True)
    if accounts.enabled and actor.get()['role']!='admin' and payload.get('image'):
        raise HTTPException(403,'普通用户请使用项目内的图片版本')
    if any(key in payload for key in ("_version", "resume_from", "retry_of")):
        raise HTTPException(status_code=400, detail="恢复执行请使用任务 retry 接口。")
    for key in ("image_version", "scene_version"):
        if payload.get(key) is not None:
            validate_job_id(payload[key])
    if payload.get("image") is not None and (not isinstance(payload["image"], str) or not payload["image"].strip()):
        raise HTTPException(status_code=400, detail="image must be a local image path")
    if payload.get("image") and payload.get("image_version"):
        raise HTTPException(status_code=400, detail="请只选择一种源图引用。")
    with _tasks().condition:
        if not (DATA_DIR / job_id).exists():
            _tasks().ensure_idle(job_id)
        if operation in {"image", "pipeline"}:
            _job_path(job_id)
        else:
            _existing_job(job_id)
        task = _tasks().submit(job_id, operation, payload)
    return JSONResponse(status_code=202, content=task, headers={"Location": f"/tasks/{task['task_id']}"})


@contextmanager
def _project_write(job_id, create=False):
    # Check existence and reserve the project in one critical section, so a
    # concurrent delete cannot be followed by a lock recreating its directory.
    with _tasks().condition:
        _tasks().ensure_idle(job_id)
        path = _job_path(job_id) if create else _existing_job(job_id)
        reservation = _tasks().chat(job_id)
        reservation.__enter__()
    try:
        yield path
    finally:
        reservation.__exit__(None, None, None)


def _prompt(payload):
    prompt = payload.get("prompt", "")
    if not isinstance(prompt, str) or not prompt.strip():
        raise HTTPException(status_code=400, detail="prompt is required")
    if not isinstance(payload.get("negative_prompt", ""), str):
        raise HTTPException(status_code=400, detail="negative_prompt must be a string")


def _budget(payload: Dict) -> Optional[int]:
    value = payload.get("particle_budget")
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise HTTPException(status_code=400, detail="particle_budget must be a non-negative integer (0 = full scene)")
    return value


@app.exception_handler(ValueError)
async def invalid_asset(request, error):
    return JSONResponse(status_code=400, content={"detail": str(error)})


@app.get("/")
def home(request:Request) -> RedirectResponse:
    return RedirectResponse('/admin' if entry(request)=='admin' else '/chat')


@app.get("/jobs")
def list_jobs(showcase: bool = False) -> Dict:
    jobs = []
    for path in DATA_DIR.iterdir():
        if not path.is_dir() or path.name.startswith("."):
            continue
        published=accounts.published(path.name) if accounts.enabled else projects.load_project(path).get('favorite',False)
        if showcase and not published:continue
        if accounts.enabled and not (accounts.readable(path.name,DATA_DIR) if showcase else accounts.writable(path.name)):
            continue
        latest = _tasks().latest(path.name)
        try:
            saved = projects.snapshot(path)
        except FileNotFoundError:
            continue  # A concurrent delete may move an idle project to trash.
        from api.previews import showcase_status
        visibility = showcase_status({**saved,'favorite':True}, path, latest)
        if not published and visibility['visible']:visibility={**visibility,'message':'场景已就绪，可上架'}
        if showcase and not visibility['visible']:
            continue
        if saved["versions"] or latest or (path / "project.json").exists() or (path / "chat_history.json").exists():
            jobs.append({key: saved.get(key) for key in ("job_id", "name", "favorite", "prompt", "created_at", "updated_at", "image_ready", "scene_ready", "scene_stale", "thumbnail_url", "current_scene_version")})
            jobs[-1].update(published=published,owner=accounts.owner(path.name) if actor.get() and actor.get()['role']=='admin' else None,permissions={'write':accounts.writable(path.name)}, task=latest if accounts.writable(path.name) else None, version_count=len(saved["versions"]), showcase_status=visibility)
            if not accounts.writable(path.name):jobs[-1]['prompt']=''
    jobs.sort(key=lambda item: item["updated_at"], reverse=True)
    order = projects.read_json(DATA_DIR / '.showcase-order.json', [])
    ranks = {job_id: index for index, job_id in enumerate(order)}
    favorites = sorted((item for item in jobs if item.get('published')), key=lambda item: (ranks.get(item['job_id'], len(ranks)), item['created_at'], item['job_id']))
    for index, item in enumerate(favorites):
        item['showcase_position'] = index + 1
    if showcase:
        jobs = favorites
    return {"jobs": jobs}


@app.post('/projects/showcase-order')
def save_showcase_order(payload: Dict):
    ids = payload.get('job_ids')
    if not isinstance(ids, list) or len(ids) > 10000 or any(not isinstance(x, str) for x in ids) or len(set(ids)) != len(ids):
        raise ValueError('请提交不重复的收藏项目列表。')
    for job_id in ids:
        validate_job_id(job_id)
    with _tasks().condition:
        favorites = {p.name for p in DATA_DIR.iterdir() if p.is_dir() and not p.name.startswith('.') and (accounts.published(p.name) if accounts.enabled else projects.load_project(p).get('favorite'))}
        if set(ids) != favorites:
            raise HTTPException(status_code=409, detail='收藏列表已变化，请刷新后重试排序。')
        projects.atomic_json(DATA_DIR / '.showcase-order.json', ids)
        accounts.audit('调整展示顺序',f'{len(ids)} 个作品')
    return {'job_ids': ids}


@app.post('/admin/projects/{job_id}/publication')
def publish_project(job_id:str,payload:Dict):
    accounts.admin()
    if type(payload.get('published')) is not bool:raise ValueError('展示状态必须为布尔值')
    with _project_write(job_id) as path:
        if payload['published']:
            from api.previews import showcase_status
            status=showcase_status({**projects.snapshot(path),'favorite':True},path,_tasks().latest(job_id))
            if not status['visible']:raise HTTPException(409,status['message'])
        accounts.publish(job_id,payload['published'])
        accounts.audit('上架作品' if payload['published'] else '下架作品',job_id)
    return {'job_id':job_id,'published':payload['published']}


@app.post("/projects", status_code=201)
def new_project(payload: Optional[Dict] = None):
    job_id = f"chat-{uuid.uuid4().hex[:12]}"
    with _project_write(job_id, create=True) as path:
        return JSONResponse(status_code=201, content=projects.update_project(path, payload or {}))


@app.post('/jobs/{job_id}/clone',status_code=201)
def clone_project(job_id:str):
    accounts.require(job_id,DATA_DIR)
    source=_existing_job(job_id)
    with _tasks().condition:
        _tasks().ensure_idle(job_id)
        new_id=f'chat-{uuid.uuid4().hex[:12]}'
        target=_job_path(new_id)
        saved=projects.load_project(source)
        saved=json.loads(json.dumps(saved));saved['job_id']=new_id;saved['name']=saved['name']+' · 副本'
        saved['favorite']=False;saved['created_at']=saved['updated_at']=projects.now()
        for version in saved.get('versions',[]):version['task_id']=None
        for folder in [source,*((source/'versions').iterdir() if (source/'versions').exists() else [])]:
            if not folder.is_dir():continue
            dest=target/folder.relative_to(source);dest.mkdir(parents=True,exist_ok=True)
            for name in projects.ASSETS | {'thumbnail.jpg','image_camera.json','image_evidence.json'}:
                if (folder/name).is_file():shutil.copy2(folder/name,dest/name)
        projects.atomic_json(target/'project.json',saved)
    return projects.snapshot(target)


@app.post("/jobs/{job_id}/project")
def edit_project(job_id: str, payload: Dict):
    with _project_write(job_id) as path:
        return projects.update_project(path, payload)


@app.get("/jobs/{job_id}/cover-design")
def cover_design(job_id: str):
    return app.state.cover_designs.status(_existing_job(job_id))


@app.post("/jobs/{job_id}/delete")
def delete_project(job_id: str):
    with _project_write(job_id) as path:
        trash_id = f"{job_id}--{uuid.uuid4().hex[:12]}"
        target = DATA_DIR / ".trash" / trash_id
        target.parent.mkdir(parents=True, exist_ok=True)
        projects.atomic_json(path / "trash.json", {"trash_id": trash_id, "job_id": job_id, "deleted_at": projects.now(), "name": projects.load_project(path)["name"]})
        path.rename(target)
    return {"trash_id": trash_id, "message": "项目已移入回收站，可恢复或清理磁盘空间。"}


def _trash_path(trash_id):
    validate_job_id(trash_id)
    target = DATA_DIR / ".trash" / trash_id
    if not target.is_dir() or not (target / "trash.json").exists():
        raise HTTPException(status_code=404, detail="回收站项目不存在。")
    return target


@app.get("/trash")
def list_trash():
    root = DATA_DIR / ".trash"
    return {"projects": sorted([projects.read_json(p / "trash.json", {}) for p in root.iterdir() if p.is_dir() and accounts.writable(projects.read_json(p/'trash.json',{}).get('job_id',''))], key=lambda p: p.get("deleted_at", ""), reverse=True) if root.exists() else []}


@app.post("/trash/{trash_id}/restore")
def restore_project(trash_id: str):
    target = _trash_path(trash_id)
    record = projects.read_json(target / "trash.json")
    validate_job_id(record["job_id"])
    path = DATA_DIR / record["job_id"]
    with _tasks().condition:
        _tasks().ensure_idle(record["job_id"])
        if path.exists():
            raise HTTPException(status_code=409, detail="同名项目已存在，无法恢复。")
        target.rename(path)
        (path / "trash.json").unlink()
    return projects.snapshot(path)


@app.post("/trash/{trash_id}/purge")
def purge_project(trash_id: str):
    target = _trash_path(trash_id)
    with _tasks().condition:
        job_id = projects.read_json(target / "trash.json")["job_id"]
        _tasks().ensure_idle(job_id)
        shutil.rmtree(target)
        _tasks().forget(job_id)
    return {"message": "回收站项目文件已永久清理。"}


def _scene_version(path, version=None):
    saved = projects.load_project(path)
    version = version or saved["current_scene_version"]
    if not version:
        raise HTTPException(status_code=404, detail="scene not generated yet")
    try:
        record = projects.get_version(path, version, saved)
        target = projects.resolve_version(path, version)
    except KeyError:
        raise HTTPException(status_code=404, detail="version not found")
    if not record.get("scene_ready"):
        raise HTTPException(status_code=404, detail="此版本的场景尚未通过校验。")
    return record, target


@app.get("/jobs/{job_id}/scene_info")
def scene_info(job_id: str, version: Optional[str] = None) -> Dict:
    path = _existing_job(job_id)
    record, target = _scene_version(path, version)
    scene = target / "scene.ply"
    if not scene.exists() or scene.stat().st_size == 0:
        raise HTTPException(status_code=404, detail="scene not generated yet")
    camera_path = target / "scene_camera.json"
    if not camera_path.exists():
        raise HTTPException(status_code=404, detail="scene camera metadata missing")
    camera = read_camera(camera_path)
    manifest_path = target / "manifest.json"
    manifest = _read_json(manifest_path, {})
    source = record.get("source_image_version")
    try:opening = scene_openings.ensure(_opening_spec(job_id,record['version_id']))
    except (OSError,ValueError,RuntimeError):opening = {}
    return {"job_id": job_id, "version_id": record["version_id"], "source_image_version": source, "camera": camera, "manifest": manifest,
            "opening": opening if opening.get('status') == 'ready' else None,
            "scene_url": projects.asset_url(job_id, record["version_id"], "scene.ply"),
            "mobile_scene_url": projects.asset_url(job_id,record['version_id'],'scene-mobile.ply'),
            "image_url": projects.asset_url(job_id, source, "image.png") if source else None}


# Tour preparation may overlap reconstruction; live decisions require a ready,
# version-bound calibrated scene. Neither endpoint creates generation tasks.
from api.tour_session import VisitSessions
visit_sessions = VisitSessions(DATA_DIR.parent / 'tour')
from api.tour_opening import opening_plans
scene_openings = opening_plans(DATA_DIR.parent / 'tour')


def _visit_scene(job_id, version_id, ready=True):
    path = _existing_job(job_id)
    try:
        projects.version_path(path, version_id)
        record = projects.get_version(path, version_id)
        target = projects.resolve_version(path, version_id)
        if ready and not record.get('scene_ready'):
            raise HTTPException(404, '所选场景尚未完成校验')
        if record.get('kind') != 'scene' and not record.get('scene_ready'):
            raise HTTPException(400, '所选版本不是场景')
        # A newer image in the project must never replace this scene's source.
        source_id = record.get('source_image_version')
        image_path = target / 'image.png'
        if not image_path.is_file() and source_id:
            image_path = projects.resolve_version(path, source_id) / 'image.png'
        if not image_path.is_file():
            raise HTTPException(404, '所选场景没有可读取的重建源图')
        camera_path = target / 'scene_camera.json'
        camera = read_camera(camera_path) if camera_path.is_file() and record.get('scene_ready') else None
        if ready and (camera is None or not _nonempty(target / 'scene.ply')):
            raise HTTPException(404, '所选场景资产暂时不可用')
        return {'id': f'{job_id}:{version_id}', 'title': projects.load_project(path).get('name',job_id), 'camera': camera, '_path': target, '_image_path': image_path}
    except KeyError as error:
        raise HTTPException(404, '所选场景版本不存在') from error
    except (ValueError,OSError) as error:
        raise HTTPException(400, str(error)) from error


@app.post('/jobs/{job_id}/versions/{version_id}/tour/prepare')
def prepare_scene_visit(job_id: str, version_id: str, body: Dict):
    return visit_sessions.prepare(_visit_scene(job_id,version_id,ready=False),body)


def _opening_spec(job_id,version_id):
    path=_existing_job(job_id)
    try:
        record=projects.get_version(path,version_id)
        if record.get('kind')=='image' and not record.get('image_ready'):raise HTTPException(404,'源图尚未生成完成')
        target=projects.resolve_version(path,version_id)
        source_id=record.get('source_image_version') or version_id
        image=target/'image.png'
        if not image.is_file():image=projects.resolve_version(path,source_id)/'image.png'
        if not image.is_file():raise HTTPException(404,'入场分析的源图尚未就绪')
        camera=read_camera(target/'scene_camera.json') if record.get('scene_ready') else None
        return {'job_id':job_id,'source_version_id':source_id,'scene_id':f'{job_id}:{version_id}' if record.get('kind')=='scene' or record.get('scene_ready') else None,'camera':camera,'_path':target,'_image_path':image}
    except (KeyError,ValueError,OSError) as error:raise HTTPException(404,'入场分析的版本或源图不可用') from error


@app.post('/jobs/{job_id}/versions/{version_id}/tour/opening')
def prepare_scene_opening(job_id:str,version_id:str):
    result=scene_openings.ensure(_opening_spec(job_id,version_id))
    return JSONResponse(result,status_code=200 if result['status']=='ready' else 202 if result['status']=='preparing' else 502)


@app.post('/jobs/{job_id}/versions/{version_id}/tour/decide')
def decide_scene_visit(job_id: str, version_id: str, body: Dict):
    return visit_sessions.decide(_visit_scene(job_id,version_id),body)


@app.get("/jobs/{job_id}/scene_preview")
def scene_preview(job_id: str, version: Optional[str] = None, detail: int = Query(1, ge=1, le=2)):
    from api.previews import point_preview
    path = _existing_job(job_id)
    record, target = _scene_version(path, version)
    try:
        payload = point_preview(target, detail=detail)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="场景预览资产暂时不可用。")
    return Response(payload, media_type="application/octet-stream", headers={
        "Cache-Control": "private, max-age=300", "X-Scene-Version": record['version_id'],
    })


app.mount("/assets", StaticFiles(directory=ROOT / "app/dist/assets", check_dir=False), name="frontend-assets")
app.mount("/phase8", StaticFiles(directory=ROOT / "app/public/phase8", check_dir=False), name="phase8-assets")


@app.get("/health")
def health() -> Dict[str, str]:
    return {"status": "ok", "stage": "background-tasks", "version": app.version}


@app.get("/tools")
def tools() -> List[Dict]:
    return list_tools()


@app.get("/tools/{name}/schema")
def tool_schema(name: str) -> Dict:
    for schema in tool_schemas():
        if schema["name"] == name:
            return schema
    raise HTTPException(status_code=404, detail=f"unknown tool: {name}")


@app.post("/jobs", status_code=202)
def create_job(payload: Dict) -> JSONResponse:
    """Queue the full pipeline and return a durable execution ID (HTTP 202).

    Body:
        {
          "job_id": "demo",            # optional, defaults to a fresh id
          "prompt": "a quiet reading pavilion ...",
          "negative_prompt": "blurry, low quality",
          "particle_budget": 0          # optional, 0 keeps every Gaussian
        }

    Query GET /tasks/{task_id} for progress and the final result.
    """
    import uuid
    job_id = payload.get("job_id") or f"job-{uuid.uuid4().hex[:8]}"
    _prompt(payload)
    if "generation" in payload:
        payload["generation"] = validate_settings(payload["generation"])
    if "_image_params" in payload:
        raise ValueError("内部生成参数不能由客户端提交。")
    payload["particle_budget"] = _budget(payload)
    return _submit(job_id, "pipeline", payload)


@app.post("/jobs/{job_id}/image", status_code=202)
def job_image(job_id: str, payload: Optional[Dict] = None) -> JSONResponse:
    payload = payload or {}
    if "generation" in payload:
        payload["generation"] = validate_settings(payload["generation"])
    if "_image_params" in payload:
        raise ValueError("内部生成参数不能由客户端提交。")
    if 'description_zh' in payload:
        if payload.get('prompt') or payload.get('negative_prompt'):
            raise ValueError('中文场景生成无需传入内部英文文本。')
        payload.update(agent_service.validate_description(payload))
    else:
        _prompt(payload)
    return _submit(job_id, "image", payload)


@app.post('/jobs/{job_id}/expand',status_code=202)
def job_expand(job_id: str,payload: Optional[Dict]=None)->JSONResponse:
    from api.image_geometry import validate_expansion
    payload=dict(payload or {})
    if set(payload)-{'image_version','expansion','request_id','seed'}:
        raise ValueError('扩图请求只接受源图版本、扩展幅度、种子和请求 ID。')
    if 'seed' in payload and (type(payload['seed']) is not int or not 0<=payload['seed']<=0xFFFFFFFF):
        raise ValueError('扩图种子需为 0–4294967295 的整数。')
    _existing_job(job_id)
    payload['expansion']=validate_expansion(payload.get('expansion',{}))
    return _submit(job_id,'expand',payload)


@app.post("/jobs/{job_id}/scene", status_code=202)
def job_scene(job_id: str, payload: Optional[Dict] = None) -> JSONResponse:
    payload = payload or {}
    _existing_job(job_id)
    return _submit(job_id, "scene", payload)


@app.post("/jobs/{job_id}/reconstruct", status_code=202)
def reconstruct(job_id: str, payload: Optional[Dict] = None) -> JSONResponse:
    """Run SHARP, viewer preparation and verification without browser chaining."""
    payload = payload or {}
    _existing_job(job_id)
    payload["particle_budget"] = _budget(payload)
    return _submit(job_id, "scene_pipeline", payload)


@app.post("/jobs/{job_id}/viewer", status_code=202)
def job_viewer(job_id: str, payload: Optional[Dict] = None) -> JSONResponse:
    payload = payload or {}
    budget = _budget(payload)
    _existing_job(job_id)
    payload["particle_budget"] = budget
    return _submit(job_id, "viewer", payload)


@app.post("/jobs/{job_id}/verify", status_code=202)
def job_verify(job_id: str, payload: Optional[Dict] = None) -> JSONResponse:
    _existing_job(job_id)
    return _submit(job_id, "verify", payload or {})


@app.get("/tasks/{task_id}")
def task_status(task_id: str):
    try:
        return _tasks().get(task_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="task not found")


@app.post("/tasks/{task_id}/retry", status_code=202)
def retry_task(task_id: str, payload: Optional[Dict] = None):
    try:
        _existing_job(_tasks().get(task_id)["job_id"])
        task = _tasks().retry(task_id, (payload or {}).get('request_id'))
        accounts.audit('重试生成任务',task_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="task not found")
    return JSONResponse(status_code=202, content=task, headers={"Location": f"/tasks/{task['task_id']}"})


@app.post("/jobs/{job_id}/chat")
def job_chat(job_id: str, payload: Dict) -> JSONResponse:
    """Chinese scene discussion, explicit refinement, or revision-bound selection.

    English is compiled separately by the background image execution.
    """
    message = (payload or {}).get("message", "")
    action = payload.get('action', 'discuss')
    if not isinstance(message, str) or (action == 'discuss' and not message.strip()):
        raise HTTPException(status_code=400, detail="message is required")
    @contextmanager
    def transaction(create=False):
        with _project_write(job_id, create=False) as path:
            projects.ensure_project(path)
            yield path
    result = agent_service.chat(job_id, message, data_dir=DATA_DIR, action=action,
                                description_zh=payload.get('description_zh'), negative_zh=payload.get('negative_zh'),
                                option_id=payload.get('option_id'), creative_revision=payload.get('creative_revision'),
                                continue_discussion=payload.get('continue_discussion', True),
                                request_id=payload.get('request_id'), transaction=transaction)
    return JSONResponse(content=result)


@app.get("/jobs/{job_id}/chat/prompt")
def job_chat_prompt(job_id: str) -> JSONResponse:
    """Return the current Chinese draft and discussion, or legacy English draft."""
    path = _existing_job(job_id)
    draft = projects.load_project(path).get("draft", {})
    creative = agent_service.read_creative(path)
    if "description_zh" in draft or draft.get("prompt"):
        return JSONResponse(content={"job_id": job_id, **draft, "creative": creative, "source": "draft"})
    if creative.get('description_zh'):
        return JSONResponse(content={'job_id': job_id, 'description_zh': creative['description_zh'], 'negative_zh': creative['negative_zh'], 'creative': creative, 'source': 'creative'})
    intent = path / "intent.json"
    if intent.exists():
        try:
            data = json.loads(intent.read_text(encoding="utf-8"))
            if data.get("prompt"):
                return JSONResponse(content={"job_id": job_id, "prompt": data["prompt"],
                                             "negative_prompt": data.get("negative_prompt", ""),
                                             "source": "intent"})
        except Exception:
            pass
    last = agent_service.last_prompt(job_id, data_dir=DATA_DIR)
    if last:
        return JSONResponse(content={"job_id": job_id, **last, "source": "agent"})
    return JSONResponse(content={"job_id": job_id, "prompt": None, "creative": creative, "source": "none"})


@app.get("/jobs/{job_id}/image_data")
def job_image_data(job_id: str) -> JSONResponse:
    """Base64 PNG of the generated image, for embedding into the chat UI."""
    project_path = _existing_job(job_id)
    version = projects.load_project(project_path)["current_image_version"]
    path = projects.resolve_version(project_path, version) / "image.png" if version else project_path / "image.png"
    if not _nonempty(path):
        raise HTTPException(status_code=404, detail="image not generated yet")
    import base64
    return JSONResponse(content={"job_id": job_id, "image_b64": base64.b64encode(path.read_bytes()).decode()})


@app.get("/jobs/{job_id}/particles_data")
def job_particles_data(job_id: str) -> JSONResponse:
    """Base64 particles.bin + manifest + camera, for in-page 3D rendering."""
    _, path = _scene_version(_existing_job(job_id))
    for name in ("particles.bin", "manifest.json", "scene_camera.json"):
        if not (path / name).exists():
            raise HTTPException(status_code=404, detail=f"{name} not ready yet")
    import base64
    particles_b64 = base64.b64encode((path / "particles.bin").read_bytes()).decode()
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    camera = json.loads((path / "scene_camera.json").read_text(encoding="utf-8"))
    return JSONResponse(content={"job_id": job_id, "particles_b64": particles_b64,
                                 "manifest": manifest, "camera": camera})


def _frontend_file(name: str) -> FileResponse:
    page = ROOT / "app/dist" / name
    if not page.exists():
        raise HTTPException(status_code=503, detail="frontend is not built; run ./scripts/start.sh")
    return FileResponse(str(page), media_type="text/html", headers={"Cache-Control": "no-store"})


@app.get("/chat")
def chat_frontend() -> FileResponse:
    return _frontend_file("chat/index.html")


@app.get("/viewer")
def viewer_frontend() -> FileResponse:
    return _frontend_file("index.html")


@app.get("/jobs/{job_id}/state")
def job_state(job_id: str) -> JSONResponse:
    path = _existing_job(job_id)
    saved = projects.snapshot(path)
    scene_version = saved["current_scene_version"]
    target = projects.resolve_version(path, scene_version) if scene_version else path
    validation = target / "validation.json"
    manifest = target / "manifest.json"
    events_path = path / "events.jsonl"
    creative, chat_history = agent_service.read_conversation(path)
    payload: Dict = {**saved, "task": _tasks().latest(job_id), "creative": creative, "chat_history": chat_history}
    if validation.exists():
        payload["validation"] = _read_json(validation, {})
    if manifest.exists():
        payload["manifest"] = _read_json(manifest, {})
    if events_path.exists():
        lines = [l for l in events_path.read_text(encoding="utf-8").splitlines() if l.strip()]
        payload["events"] = []
        for line in lines[-50:]:
            try:
                payload["events"].append(json.loads(line))
            except ValueError:
                continue
    payload['permissions']={'write':accounts.writable(job_id)}
    if not accounts.writable(job_id):
        payload.update(task=None,creative=None,chat_history=[],events=[])
    return JSONResponse(content=payload)


def _serve_asset(path, name):
    if name=='scene-mobile.ply':
        from api.mobile_scene import build_mobile_scene
        try:target,_=build_mobile_scene(path)
        except FileNotFoundError:raise HTTPException(404,'场景资产尚未就绪')
        except (ValueError,RuntimeError):raise HTTPException(409,'轻量场景暂不可用，请使用完整精度')
        return FileResponse(target,media_type='application/octet-stream',filename=name)
    from api.image_progress import is_progress_asset
    allowed = projects.ASSETS | {"thumbnail.jpg"}
    if name not in allowed and not is_progress_asset(name):
        raise HTTPException(status_code=400, detail=f"asset not allowed: {name}")
    path = path / name
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"asset missing: {name}")
    media = "application/octet-stream"
    if name.endswith(".json"):
        media = "application/json"
    elif name.endswith(".png"):
        media = "image/png"
    elif name.endswith(".jpg"):
        media = "image/jpeg"
    return FileResponse(str(path), media_type=media, filename=name)


@app.get("/jobs/{job_id}/versions/{version_id}/image-progress")
def image_progress(job_id: str, version_id: str):
    path = _existing_job(job_id)
    try:
        target = projects.resolve_version(path, version_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="version not found")
    value = _read_json(target / "diffusion.json")
    if not isinstance(value, dict):
        value = {"schema_version": 1, "status": "preparing", "run_id": "preparing", "keywords": [], "frames": [], "noise": None, "current": 0, "total": 0}
    return JSONResponse(value, headers={"Cache-Control": "no-store"})


@app.get("/jobs/{job_id}/versions/{version_id}/assets/{name}")
def version_asset(job_id: str, version_id: str, name: str):
    path = _existing_job(job_id)
    try:
        target = projects.resolve_version(path, version_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="version not found")
    return _serve_asset(target, name)


@app.get("/jobs/{job_id}/assets/{name}")
def job_asset(job_id: str, name: str) -> FileResponse:
    path = _existing_job(job_id)
    saved = projects.load_project(path)
    image_asset = name in {"image.png", "thumbnail.jpg", "image_evidence.json", "intent.json", "request.json"}
    version = saved["current_image_version"] if image_asset else saved["current_scene_version"]
    return _serve_asset(projects.resolve_version(path, version) if version else path, name)


@app.get("/frontend8")
def frontend8() -> RedirectResponse:
    return RedirectResponse("/viewer")


@app.get("/frontend")
def frontend() -> RedirectResponse:
    return RedirectResponse("/viewer")
