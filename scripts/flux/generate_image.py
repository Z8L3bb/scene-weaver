"""Klein generation or NF4 Fill outpainting under the parent GPU lease."""
from pathlib import Path
import json,os,sys,time
ROOT=Path(__file__).resolve().parents[2];sys.path.insert(0,str(ROOT))
from api.image_backend import KLEIN,KLEIN_REVISION,FILL,FILL_REVISION,FILL_NF4,FILL_NF4_REVISION,model_cache,model_prompt,fill_prompts
from api.image_geometry import camera_for_image,read_image_camera,expanded_camera,make_canvas,preserve_center,digest
from api.storage import atomic_json

def main():
    path=Path(sys.argv[1]);params=json.loads(sys.argv[2]);path.mkdir(parents=True,exist_ok=True)
    start=time.perf_counter();action=params.get('_action','generate');expand=action=='expand'
    os.environ.setdefault('TOKENIZERS_PARALLELISM','false')
    os.environ.setdefault('HF_HUB_OFFLINE','1')
    import torch
    from PIL import Image
    from api.prompt_tokens import require_prompt_fit
    torch.cuda.reset_peak_memory_stats()
    prompt=model_prompt(params['prompt'],params.get('negative_prompt',''))
    capture=None;geometry=None;preservation={};token_counts=None;clip_prompt=None
    common={'cache_dir':str(model_cache()),'torch_dtype':torch.bfloat16,'local_files_only':True}
    load_start=time.perf_counter()
    if expand:
        from diffusers import FluxFillPipeline,FluxTransformer2DModel
        from transformers import T5EncoderModel
        source=Image.open(path/'source_image.png').convert('RGB')
        camera=read_image_camera(path/'source_image.png',path/'source_camera.json')
        canvas,mask,geometry=make_canvas(source,params['expansion']['percent'])
        canvas.save(path/'expansion_canvas.png');mask.save(path/'expansion_mask.png')
        atomic_json(path/'expansion_geometry.json',geometry)
        clip_prompt,prompt=fill_prompts(params['prompt'],params.get('negative_prompt',''))
        transformer=FluxTransformer2DModel.from_pretrained(FILL_NF4,revision=FILL_NF4_REVISION,subfolder='transformer',**common)
        transformer.to('cpu');torch.cuda.empty_cache()
        encoder=T5EncoderModel.from_pretrained(FILL_NF4,revision=FILL_NF4_REVISION,subfolder='text_encoder_2',**common)
        encoder.to('cpu');torch.cuda.empty_cache()
        pipe=FluxFillPipeline.from_pretrained(FILL,revision=FILL_REVISION,transformer=transformer,text_encoder_2=encoder,**common)
        t5_count=len(pipe.tokenizer_2.encode(prompt,truncation=False))
        clip_count=len(pipe.tokenizer.encode(clip_prompt,truncation=False))
        token_counts={'t5':t5_count,'t5_limit':512,'clip':clip_count,'clip_limit':77,'clip_truncated':clip_count>77}
        if t5_count>512:raise ValueError('扩图描述超过 Fill 的文字长度限制，请使用更简洁的描述生成源图后重试。')
        kwargs={'image':canvas,'mask_image':mask,'width':canvas.width,'height':canvas.height,'max_sequence_length':512,'prompt_2':prompt}
        old=json.loads((path/'diffusion.json').read_text()) if (path/'diffusion.json').exists() else {}
        progress={**old,'model_label':'FLUX.1 Fill','status':'denoising','current':0,'total':params['steps'],'noise':None,'frames':[]}
        def callback(pipeline,index,timestep,values):
            progress['current']=index+1;atomic_json(path/'diffusion.json',progress);return values
    else:
        from diffusers import Flux2KleinPipeline
        from scripts.flux.progress_preview import KleinProgressCapture
        token_counts=require_prompt_fit(params['prompt'],params.get('negative_prompt',''),KLEIN)
        pipe=Flux2KleinPipeline.from_pretrained(KLEIN,revision=KLEIN_REVISION,**common)
        capture=KleinProgressCapture(pipe,path,params['steps'],params['width'],params['height'],params.get('progress_preview',True))
        callback=capture.callback;kwargs={'width':params['width'],'height':params['height'],'max_sequence_length':512}
    pipe.enable_model_cpu_offload();pipe.vae.enable_tiling();pipe.vae.enable_slicing()
    load_sec=time.perf_counter()-load_start
    t=time.perf_counter()
    with torch.inference_mode():
        generated=pipe(prompt=clip_prompt if expand else prompt,num_inference_steps=params['steps'],guidance_scale=params['guidance_scale'],generator=torch.Generator('cpu').manual_seed(params['seed']),callback_on_step_end=callback,callback_on_step_end_tensor_inputs=['latents'],**kwargs).images[0]
    torch.cuda.synchronize();inference_sec=time.perf_counter()-t
    if expand:
        generated.save(path/'expansion_raw.png');final,preservation=preserve_center(source,generated,geometry)
        final.save(path/'image.png');camera=expanded_camera(camera,geometry,path/'image.png')
        progress.update(status='complete',final='image.png');atomic_json(path/'diffusion.json',progress)
    else:
        generated.save(path/'image.png');camera=camera_for_image(path/'image.png');capture.finish();capture.close()
    atomic_json(path/'image_camera.json',camera)
    atomic_json(path/'image_evidence.json',{**params,'model':FILL if expand else KLEIN,'revision':FILL_REVISION if expand else KLEIN_REVISION,
        'action':action,'width':generated.width,'height':generated.height,'effective_prompt':prompt,
        'clip_prompt':clip_prompt,'outpaint_prompt_version':2 if expand else None,
        'negative_prompt_mode':'natural_language_constraint','image_sha256':digest(path/'image.png'),
        'source_sha256':digest(path/'source_image.png') if expand else None,'geometry':geometry,'preservation':preservation,
        'scheduler':type(pipe.scheduler).__name__,'token_counts':token_counts,'offload_mode':'model','quantization':'transformer_and_t5_nf4' if expand else 'none',
        'quantized_checkpoint':{'model':FILL_NF4,'revision':FILL_NF4_REVISION} if expand else None,
        'model_load_sec':round(load_sec,2),'inference_sec':round(inference_sec,2),'total_sec':round(time.perf_counter()-start,2),
        'vram_peak_gb':round(torch.cuda.max_memory_allocated()/2**30,3),'torch_version':torch.__version__})
    print('image ready:',path/'image.png',flush=True)
    return 0
if __name__=='__main__':raise SystemExit(main())
