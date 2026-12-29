"""Real Klein latent previews; leave sampling and random draws untouched."""
import copy, functools, json, uuid
from pathlib import Path
from api.storage import atomic_json

class KleinProgressCapture:
    def __init__(self,pipe,path,steps,width,height,enabled=True):
        self.pipe,self.path=pipe,Path(path)
        self.width,self.height=width,height;self.steps=steps;self.enabled=enabled
        self.vae=copy.deepcopy(pipe.vae) if enabled else None
        self.original_prepare=pipe.prepare_latents;self.ids=None
        old=json.loads((self.path/'diffusion.json').read_text()) if (self.path/'diffusion.json').exists() else {}
        self.data={'schema_version':1,'model_label':'FLUX.2 Klein','status':'loading','run_id':uuid.uuid4().hex,
            'keywords':old.get('keywords',[]),'current':0,'total':steps,'width':width,'height':height,
            'noise':None,'frames':[],'preview_method':'VAE decode of actual FlowMatch current latents'}
        @functools.wraps(self.original_prepare)
        def prepare(*args,**kwargs):
            import torch
            from PIL import Image
            result=self.original_prepare(*args,**kwargs);self.ids=result[1]
            latent=pipe._unpack_latents_with_ids(result[0],self.ids,height//(pipe.vae_scale_factor*2),width//(pipe.vae_scale_factor*2))
            channel=latent[0,0].float().cpu()
            pixels=((1+torch.erf(channel/2**.5))*127.5).clamp(0,255).byte().numpy()
            Image.fromarray(pixels).convert('RGB').save(self.path/'diffusion-noise.png')
            self.data.update(status='denoising',noise='diffusion-noise.png');self.save()
            return result
        pipe.prepare_latents=prepare;self.save()
    def save(self):atomic_json(self.path/'diffusion.json',self.data)
    def callback(self,pipeline,index,timestep,values):
        import torch
        import torch.nn.functional as F
        self.data.update(status='denoising',current=index+1)
        if self.enabled and self.ids is not None:
            try:
                with torch.inference_mode():
                    latent=pipeline._unpack_latents_with_ids(values['latents'].detach(),self.ids,self.height//(pipeline.vae_scale_factor*2),self.width//(pipeline.vae_scale_factor*2)).float()
                    mean=self.vae.bn.running_mean.view(1,-1,1,1).to(latent.device)
                    std=(self.vae.bn.running_var.view(1,-1,1,1)+self.vae.config.batch_norm_eps).sqrt().to(latent.device)
                    latent=pipeline._unpatchify_latents(latent*std+mean)
                    ratio=min(1,48/max(latent.shape[-2:]))
                    if ratio<1:latent=F.interpolate(latent,size=(max(8,round(latent.shape[-2]*ratio)),max(8,round(latent.shape[-1]*ratio))),mode='bilinear',align_corners=False)
                    self.vae.to(device='cuda',dtype=torch.float32)
                    decoded=self.vae.decode(latent,return_dict=False)[0]
                    image=pipeline.image_processor.postprocess(decoded,output_type='pil')[0]
                    name=f'diffusion-step-{index+1:03d}.jpg';temporary=self.path/'.diffusion-preview.tmp'
                    image.save(temporary,format='JPEG',quality=87);temporary.replace(self.path/name)
                    self.data['frames'].append({'step':index+1,'timestep':float(timestep),'file':name})
            except RuntimeError:
                self.enabled=False;self.vae.to('cpu');self.data['preview_unavailable']=True
        self.save();return values
    def finish(self):self.data.update(status='complete',final='image.png');self.save()
    def close(self):
        self.pipe.prepare_latents=self.original_prepare
        if self.vae is not None:self.vae.to('cpu')
