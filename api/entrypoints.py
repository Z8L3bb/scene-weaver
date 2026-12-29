"""Trusted listener identity; never infer privileges from Host or client headers."""
class EntryApp:
    def __init__(self,app,entry):
        if entry not in {'user','admin'}:raise ValueError('Unknown entry')
        self.app,self.entry=app,entry
    async def __call__(self,scope,receive,send):
        scope=dict(scope,scene_entry=self.entry)
        await self.app(scope,receive,send)

def entry(request):return request.scope.get('scene_entry','user')
