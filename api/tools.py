from __future__ import annotations


def tool_schemas():
    return [
        {
            "name": "generate_image",
            "description": "Generate a FLUX.2 Klein image for a job.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "job_id": {"type": "string"},
                    "prompt": {"type": "string"},
                    "negative_prompt": {"type": "string"},
                    "width": {"type": "integer"},
                    "height": {"type": "integer"},
                    "steps": {"type": "integer"},
                    "guidance_scale": {"type": "number"},
                    "seed": {"type": "integer"}
                },
                "required": ["job_id", "prompt"]
            }
        },
        {
            "name": "generate_scene",
            "description": "Run SHARP single image to 3D Gaussian scene prediction.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "job_id": {"type": "string"},
                    "image": {"type": "string", "description": "Optional path override; default data/jobs/<job_id>/image.png"}
                },
                "required": ["job_id"]
            }
        },
        {
            "name": "prepare_viewer",
            "description": "Prepare particles.bin and manifest.json for web viewer.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "job_id": {"type": "string"},
                    "particle_budget": {"type": "integer", "minimum": 0, "default": 0, "description": "0 keeps all Gaussians; the viewer always uses the full PLY"}
                },
                "required": ["job_id"]
            }
        },
        {
            "name": "verify_scene",
            "description": "Validate scene resources and write validation.json.",
            "input_schema": {
                "type": "object",
                "properties": {
                    "job_id": {"type": "string"}
                },
                "required": ["job_id"]
            }
        }
    ]


def list_tools():
    return [
        {"name": s["name"], "description": s["description"]}
        for s in tool_schemas()
    ]
